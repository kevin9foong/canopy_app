import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A walk of tab and pane commands, by key and by pointer. Each seed gives
// the same commands every time. After each command the window must be one a
// person can use: one pane has the keyboard, the strip shows one tab for each
// group, and a typed word reaches that pane and no other. Now and then a
// second command comes right after the first, with the word right after it.
export async function walk(page: Page, origin: string) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error.message)));
  const seeds = (process.env.WALK_SEEDS ?? "1,2,3,4,5,6").split(",");
  const steps = Number(process.env.WALK_STEPS ?? 60);
  const tabs = page.getByRole("tab");
  const key = (keys: string) => () => page.keyboard.press(keys);
  // A pointer command picks its tab with the next number of the seed.
  const some = async (next: () => number) =>
    tabs.nth(Math.floor(next() * (await tabs.count())));
  const moves = (
    [
      ["Meta+t", 3],
      ["Meta+d", 3],
      ["Meta+Shift+d", 2],
      ["Meta+w", 4],
      ["Meta+Alt+w", 1],
      ["Meta+Shift+t", 2],
      ["Meta+Shift+BracketLeft", 2],
      ["Meta+Shift+BracketRight", 2],
      ["Control+Tab", 1],
      ["Meta+1", 1],
      ["Meta+2", 1],
      ["Meta+9", 1],
      ["Meta+Alt+ArrowLeft", 1],
      ["Meta+Alt+ArrowRight", 1],
      ["Meta+Alt+ArrowUp", 1],
      ["Meta+Alt+ArrowDown", 1],
      ["Meta+Shift+Enter", 1],
      [
        "click a tab",
        2,
        async (next: () => number) => (await some(next)).click(),
      ],
      [
        "click +",
        1,
        () =>
          page.getByRole("button", { name: "New tab", exact: true }).click(),
      ],
      [
        "middle-click a tab",
        1,
        async (next: () => number) =>
          (await some(next)).click({ button: "middle" }),
      ],
      [
        "click the close button",
        1,
        () =>
          page
            .locator('[role="tab"][aria-selected="true"]')
            .locator("xpath=..")
            .getByRole("button", { name: /^Close / })
            .click(),
      ],
    ] as [string, number, ((next: () => number) => Promise<unknown>)?][]
  ).map(([name, weight, run]) => ({ name, weight, run: run ?? key(name) }));
  const total = moves.reduce((sum, move) => sum + move.weight, 0);
  // The window, read once it has come to rest.
  const rest = () =>
    page.evaluate(async () => {
      const read = () => {
        const state = window.canopyDesk.state();
        const lit = [
          ...document.querySelectorAll("[data-pane][data-focused=true]"),
        ];
        const active = document.activeElement;
        return {
          sessions: state.sessions.length,
          groups: state.groups.length,
          active: state.active,
          tabs: document.querySelectorAll('[role="tab"]').length,
          lit: lit.map((pane) => Number((pane as HTMLElement).dataset.pane)),
          keys: Number(
            (active?.closest("[data-pane]") as HTMLElement)?.dataset.pane ?? 0,
          ),
          tag: active?.tagName,
          empty: document.body.innerText.includes("No tabs in this window"),
        };
      };
      const good = (now: ReturnType<typeof read>) =>
        now.sessions === 0
          ? now.empty && now.tabs === 0
          : now.tabs === now.groups &&
            now.lit.length === 1 &&
            now.lit[0] === now.active &&
            now.keys === now.active &&
            now.tag === "TEXTAREA";
      let now = read();
      for (let n = 0; n < 60 && !good(now); n++) {
        await new Promise((done) => setTimeout(done, 50));
        now = read();
      }
      return { ...now, good: good(now) };
    });
  const typed = () =>
    page.evaluate(() =>
      window.canopyDesk
        .state()
        .sessions.map(
          ({ id }) => [id, window.canopyDesk.typed(id)] as [number, string],
        ),
    );
  let count = 0;
  let pairs = 0;
  const keyed = /^(Meta|Control)\+/;
  // How many panes a command leaves. A closed or reopened tab can have any
  // number of them.
  const leaves = (panes: number, { name }: { name: string }) => {
    if (/^Meta\+(Alt\+w|Shift\+t)$/.test(name)) return NaN;
    if (name === "Meta+t") return panes + 1;
    if (panes && /^Meta\+(Shift\+)?d$/.test(name)) return panes + 1;
    return panes && name === "Meta+w" ? panes - 1 : panes;
  };
  // The steps of a change wait, so that the next keys come before its end.
  const slow = (step: string) =>
    page.evaluate((step) => {
      for (const kind of ["create", "select", "remember", "close", "reopen"])
        window.canopyDesk[step as "hold" | "letGo"](kind);
    }, step);
  for (const seed of seeds) {
    let state = Number(seed) * 7919;
    const next = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
    await page.goto(origin + "/index.html?platform=mac&titlebar=1#tabs");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    // No shell runs a program, so a close asks nothing.
    await page.evaluate((most) => {
      for (let id = 1; id < most; id++) window.canopyDesk.idle(id);
    }, steps * 10);
    const trail: string[] = [];
    const told = () => `seed ${seed}: ${trail.join(", ")}`;
    for (let step = 0; step < steps; step++) {
      const before = await rest();
      assert.ok(before.good, `${told()} left ${JSON.stringify(before)}`);
      const choose = () => {
        let pick = next() * total;
        return moves.find((move) => (pick -= move.weight) < 0);
      };
      let move = choose();
      const opens = /^(Meta\+t|Meta\+d|Meta\+Shift\+d|click \+)$/;
      if (before.sessions === 0)
        move = moves[next() < 0.7 ? 0 : 5]; // New tab, or Reopen closed tab.
      else if (before.sessions >= 7 && opens.test(move!.name)) move = moves[3];
      // Now and then the word comes at once, before the window is at rest.
      const early = next() < 0.3 && /^(Meta|Control)\+[^A]*$/.test(move!.name);
      let second = next() < 0.25 && keyed.test(move!.name) && choose();
      if (second && !keyed.test(second.name)) second = moves[0];
      const word = `w${seed}x${step}`;
      const was = await typed();
      const at = second ? " and at once " + second.name : "";
      trail.push(
        move!.name + at + (early || second ? " and type at once" : ""),
      );
      if (second) await slow("holdStep");
      await move!.run(next);
      if (second) await (second.run as () => Promise<unknown>)();
      if (early || second) await page.keyboard.type(word);
      if (second) {
        await slow("letGo");
        pairs++;
      }
      const after = await rest();
      assert.ok(after.good, `${told()} left ${JSON.stringify(after)}`);
      assert.deepEqual(errors, [], told());
      count++;
      const left = second && leaves(leaves(before.sessions, move!), second);
      if (second && !Number.isNaN(left))
        assert.equal(after.sessions, left, `${told()}: panes left`);
      if (after.sessions === 0) continue;
      if (!early && !second) await page.keyboard.type(word);
      const got = await page
        .waitForFunction(
          ([id, word]) => window.canopyDesk.typed(id).endsWith(word),
          [after.active, word] as const,
          { timeout: 3000 },
        )
        .then(
          () => true,
          () => false,
        );
      assert.ok(got, `${told()}: no "${word}" in pane ${after.active}`);
      const now = new Map(await typed());
      // A pane that the command closed has nothing to compare.
      for (const [id, text] of was)
        if (id !== after.active && now.has(id))
          assert.equal(now.get(id), text, `${told()}: pane ${id} got keys`);
    }
  }
  console.log(
    `Browser passed a walk of ${count} tab and pane commands, ${pairs} of them with a second one at once`,
  );
}
