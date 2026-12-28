import type { Desktop } from "./harness.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { seedCards } from "./seed-cards.ts";

// Executed by each noisy pane's real cmd shell in the disposable profile.
const producer = `
const [marker, period] = process.argv.slice(2);
let line = 0, echoes = 0;
process.stdin.setRawMode(true);
process.stdin.on("data", bytes => {
  for (const byte of bytes) {
    if (byte === 120) console.log("ECHO" + ++echoes);
  }
});
setInterval(() => console.log(marker + ++line), Number(period));
`;

export async function workload({
  page,
  cwd,
  until,
}: Pick<Desktop, "page" | "until"> & { cwd: string }) {
  const intervalMs = 50;
  const cardCount = 1000;
  const state = () =>
    page.evaluate(() => window.__TAURI_INTERNALS__.invoke("window_state"));
  const initial = await state();
  assert.deepEqual(initial.groups, [initial.active], "Expected fresh profile");
  await writeFile(join(cwd, "noise.cjs"), producer, { flag: "wx" });

  // Keep the full list returned by every save inside the webview. No task
  // is submitted to the queue. Seeding is outside all interaction samples.
  await seedCards(cardCount, (first, last) =>
    page.evaluate(
      async ({ cwd, first, last }) => {
        const board = (action: unknown) =>
          window.__TAURI_INTERNALS__.invoke("board_action", { action });
        if (first === 1 && (await board({ kind: "list" })).length)
          throw Error("Expected empty board");
        for (let i = first; i <= last; i++) {
          const cards = await board({
            kind: "save",
            id: null,
            revision: null,
            draft: {
              title: "Benchmark " + String(i).padStart(4, "0"),
              instruction: "echo benchmark",
              project: "",
              cwd,
              provider: "shell",
              mode: "new",
              session: "",
              dependencies: [],
              inputs: [],
              workspace: null,
              checks: [],
              retries: 0,
              timeoutSeconds: 60,
            },
          });
          if (cards.length !== i) throw Error("Unexpected board size at " + i);
        }
      },
      { cwd, first, last },
    ),
  );

  const apply = (action: unknown) =>
    page.evaluate(
      (action: unknown) =>
        window.__TAURI_INTERNALS__.invoke("pane_action", { action }),
      action,
    );
  const create = async (
    target: number | null = null,
    axis: string | null = null,
  ) => (await apply({ kind: "create", target, axis })).active;
  const command = (id: number, data: string) =>
    page.evaluate(
      ({ id, data }) =>
        window.__TAURI_INTERNALS__.invoke("session_terminal", {
          id,
          request: { kind: "input", data: data + "\r" },
        }),
      { id, data },
    );
  const first = initial.active;
  const right = await create(first, "x");
  const noisyIds = [
    first,
    await create(first, "y"),
    right,
    await create(right, "y"),
  ];
  const cleanIds = [];
  for (let i = 0; i < 16; i++) {
    const id = await create();
    cleanIds.push(id);
    await command(id, `prompt CLEAN${id}$G`);
  }
  const selected = await apply({ kind: "select", id: first });
  assert.deepEqual(selected.groups.slice(1), cleanIds);
  // Workspace syncs externally created groups on its metadata poll.
  await until(
    "four mounted terminals",
    async () => (await page.locator("[data-pane] .xterm-rows").count()) === 4,
  );
  const focus = page.locator(
    `[data-pane="${first}"] .xterm-helper-textarea:focus`,
  );
  await focus.waitFor({ state: "attached", timeout: 45000 });
  const markers = noisyIds.map((id) => "N" + id + ":");
  for (const [i, id] of noisyIds.entries()) {
    await command(id, `.\\node.exe noise.cjs ${markers[i]} ${intervalMs}`);
  }

  // Read only visible sequence numbers, never retain terminal history.
  const progress = (previous?: number[]) =>
    until("all four visible output counters advance", async () => {
      const counters = await page.evaluate(
        ({ noisyIds, markers }) =>
          noisyIds.map((id: number, i: number) => {
            const rows = document.querySelector(
              `[data-pane="${id}"] .xterm-rows`,
            );
            if (!rows?.getClientRects().length) return 0;
            const pattern = new RegExp("^" + markers[i] + "([0-9]+)$");
            return Math.max(
              0,
              ...Array.from(rows.children, (row) =>
                Number(row.textContent.trim().match(pattern)?.[1] || 0),
              ),
            );
          }),
        { noisyIds, markers },
      );
      return (
        counters.every((n: number, i: number) => n > (previous?.[i] ?? 0)) &&
        counters
      );
    });
  await progress();
  const board = page.getByRole("dialog", { name: "Tasks" });
  await page.keyboard.press("Control+Shift+b");
  await board
    .getByRole("button", { name: "Run 1000 tasks", exact: true })
    .waitFor({ timeout: 45000 });
  const boardBefore = await progress();
  const boardAfter = await progress(boardBefore);
  assert(await board.isVisible());
  await page.keyboard.press("Escape");
  await board.waitFor({ state: "hidden" });
  await focus.waitFor({ state: "attached" });
  await progress(boardAfter);
  const { sessions, active } = await state();
  assert.equal(active, first);
  const sessionIds = sessions
    .filter((s: { id: number; ended: boolean }) => !s.ended)
    .map((s: { id: number; ended: boolean }) => s.id);
  assert.deepEqual(new Set(sessionIds), new Set([...noisyIds, ...cleanIds]));
  assert.equal(sessionIds.length, 20);
  return {
    sessionIds,
    noisyIds,
    cleanIds,
    markers,
    intervalMs,
    cardCount,
    boardBefore,
    boardAfter,
    toClean: "Control+PageDown",
  };
}
