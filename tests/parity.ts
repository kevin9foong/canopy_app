import type { Desktop } from "./harness.ts";
import assert from "node:assert/strict";
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

// desktop.ts owns the disposable cmd profile, WebView, timeout and teardown.
export async function parity({
  page,
  grid,
  prompt,
  send,
  until,
  capture,
  dir,
  evidence,
}: Desktop & { evidence: string }) {
  const git = "C:/Program Files/Git/usr/bin";
  const report: Record<string, unknown> = {
    search: "unrun",
    samples: "unrun",
    vim: "unrun",
    less: "unrun",
  };
  const write = (file: string, data: string) =>
    writeFileSync(join(dir, file), data);
  const line = (value: string) =>
    until(value, async () => (await grid()).lines.includes(value));
  const press = (key: string) => page.keyboard.press(key);
  try {
    await prompt();
    const color = "True color";
    const box = "┌───────────────┐";
    const samples = [
      "CanopyNeedle one",
      box,
      "│ -> != => ===  │",
      "└───────────────┘",
      "Unicode  café  東京  λ",
      "Emoji  😀  🌲  🧑‍💻",
      "Combining e\u0301  n\u0303",
      "\x1b[38;2;53;205;165mTrue color\x1b[0m",
      "CanopyNeedle two",
    ];
    write(
      "sample.cjs",
      "console.log(" + JSON.stringify(samples.join("\n")) + ");",
    );
    await send("node sample.cjs");
    await line("CanopyNeedle two");
    const before = await prompt();
    for (const value of [box, samples[4], color])
      assert(before.lines.includes(value));

    const palette = await page
      .locator(".xterm-rows")
      .evaluate((rows) =>
        Array.from(
          rows.querySelectorAll("span"),
          (span) => getComputedStyle(span).color,
        ),
      );
    assert(palette.includes("rgb(53, 205, 165)"), "true color foreground");
    await capture("parity-fonts");
    report.samples =
      "RGB, box and CJK checked. Emoji and ligatures require visual review";
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            window.copied = value;
          },
          readText: () =>
            new Promise((resolve) => {
              window.releasePaste = () => resolve("DELAYED");
            }),
        },
      });
      for (const type of ["copy", "paste"])
        window.addEventListener(type, (e) => e.preventDefault(), true);
    });
    await press("Control+Shift+v");
    await press("Control+Shift+f");
    const input = page.getByRole("textbox", {
      name: "Find terminal",
      exact: true,
    });
    await input.waitFor();
    assert(await input.evaluate((el) => el === document.activeElement));
    const count = (expected: string) =>
      until(
        expected,
        async () =>
          (await page
            .locator(".terminal-find [aria-live=polite]")
            .innerText()) === expected,
      );
    const marks = page.locator(
      ".xterm-screen .terminal-matches .terminal-match",
    );
    // Both fixtures start at column zero. Check against rendered rows even
    // after search has moved the viewport into scrollback.
    const highlights = (wrapped?: string) =>
      until("aligned search highlights", () =>
        marks.evaluateAll((hits, wrapped) => {
          if (wrapped ? hits.length < 2 : hits.length !== 2) return false;
          const rows = [...document.querySelectorAll(".xterm-rows > div")];
          const current = hits.filter((hit) =>
            hit.classList.contains("current"),
          );
          if (
            wrapped
              ? current.length !== hits.length
              : current.length !== 1 || current[0] !== hits[1]
          )
            return false;
          const matched = new Set();
          for (const hit of hits) {
            const box = hit.getBoundingClientRect();
            const row = rows.find((el) => {
              const rect = el.getBoundingClientRect();
              return (
                Math.abs(rect.top - box.top) < 1 &&
                Math.abs(rect.left - box.left) < 1 &&
                Math.abs(rect.height - box.height) < 1
              );
            });
            if (
              !row ||
              matched.has(row) ||
              box.width <= 0 ||
              box.height <= 0 ||
              getComputedStyle(hit).pointerEvents !== "none" ||
              getComputedStyle(hit.parentElement!).pointerEvents !== "none"
            )
              return false;
            const text = row.textContent.trimEnd();
            const range = document.createRange();
            range.selectNodeContents(row);
            const width = range.getBoundingClientRect().width;
            if (
              wrapped
                ? Math.abs(width - box.width) > 2
                : Math.abs(
                    (width * "CanopyNeedle".length) / text.length - box.width,
                  ) > 2
            )
              return false;
            matched.add(row);
          }
          const lines = rows
            .filter((row) => matched.has(row))
            .map((row) => row.textContent.trimEnd());
          return wrapped
            ? lines.join("") === wrapped
            : lines.every((line) => line.startsWith("CanopyNeedle"));
        }, wrapped),
      );
    const clearHighlights = () =>
      until(
        "removed search highlights",
        async () => (await marks.count()) === 0,
      );
    await page.keyboard.type("CanopyNeedle");
    await count("2 of 2");
    await press("Enter");
    await count("1 of 2");
    await press("Enter");
    await count("2 of 2");
    await highlights();
    await capture("parity-search");
    await press("Enter");
    await count("1 of 2");
    await press("Shift+Enter");
    await count("2 of 2");
    await page.keyboard.type("absent");
    await count("No matches");
    await clearHighlights();
    await press("Escape");
    await input.waitFor({ state: "hidden" });
    assert.deepEqual((await prompt()).lines, before.lines);
    await send("echo RESUMED");
    // The stale read is still unresolved. It must no longer block typing.
    await line("RESUMED");
    await page.evaluate(() => window.releasePaste());
    await send("echo AFTERPASTE");
    await line("AFTERPASTE");
    const resumed = await prompt();
    assert(resumed.lines.includes("CNP>echo AFTERPASTE"));
    assert(resumed.lines.includes("CNP>echo RESUMED"));
    assert(
      !resumed.lines.some(
        (row) => row.includes("absent") || row.includes("DELAYED"),
      ),
    );
    report.abandonedPaste = "resumed before clipboard completion";
    // The theme is in Settings: Dark and Light take turns.
    const togglePalette = async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const settings = page.getByRole("dialog", { name: "Settings" });
      const dark = settings.getByRole("radio", { name: "Dark", exact: true });
      await dark.waitFor();
      const next = (await dark.isChecked()) ? "Light" : "Dark";
      await settings.getByRole("radio", { name: next, exact: true }).check();
      await press("Escape");
      await settings.waitFor({ state: "hidden" });
      await prompt();
    };
    await togglePalette();
    const query = "東京" + "WideWrap".repeat(20);
    write(
      "scroll.cjs",
      "console.log(" +
        JSON.stringify(
          query + "\n" + "more lines\n".repeat(100) + "At bottom",
        ) +
        ");",
    );
    await send("node scroll.cjs");
    await line("At bottom");
    await prompt();
    assert(!(await grid()).lines.some((l) => l.includes("WideWrap")));
    await press("Control+Shift+f");
    await input.fill(query);
    await count("1 of 1");
    await until("scrolled to wrap", async () =>
      (await grid()).lines.some((l) => l.includes("WideWrap")),
    );
    await highlights(query);
    await capture("parity-search-light");
    await press("Escape");
    await clearHighlights();
    await press("Control+Shift+c");
    await until("copied wrapped selection", () =>
      page.evaluate((text) => window.copied === text, query),
    );
    await send("echo FROMWRAP");
    await line("FROMWRAP");
    await prompt();
    await togglePalette();
    report.search = "passed";
    write(
      "input.cjs",
      [
        'const { stdin, stdout }=process; stdin.setRawMode(true); stdin.setEncoding("utf8"); let seen="";',
        'stdin.on("data", chunk=>{ seen+=chunk; if(!seen.endsWith("\\r"))return;',
        'stdin.setRawMode(false);stdin.pause();stdout.write("\\x1b[?2004l");',
        'console.log("Bytes "+Buffer.from(seen).toString("hex")); });',
        'stdout.write("\\x1b[?2004h");console.log("Composition ready");',
      ].join("\n"),
    );
    await send("node input.cjs");
    await line("Composition ready");
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.imeSetComposition", {
        text: "か",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await cdp.send("Input.imeSetComposition", {
        text: "",
        selectionStart: 0,
        selectionEnd: 0,
      });
      await cdp.send("Input.imeSetComposition", {
        text: "とう",
        selectionStart: 2,
        selectionEnd: 2,
      });
      await cdp.send("Input.insertText", { text: "東京" });
      await page.waitForFunction(
        () => !document.querySelector(".composition-view.active"),
      );
    } finally {
      await cdp.detach();
    }
    await page.evaluate(() => {
      navigator.clipboard.readText = async () => "A\nB";
    });
    await press("Control+Shift+v");
    await press("Enter");
    const echo = (await prompt()).lines.find((s) => s.startsWith("Bytes "));
    const observed = Buffer.from(echo!.slice(6), "hex").toString("utf8");
    assert(observed.startsWith("東京"), "exact IME commit");
    report.ime = "WebView2 CDP composition cancelled then committed";
    assert.equal(
      observed,
      "東京\x1b[200~A\rB\x1b[201~\r",
      "unexpected paste bytes",
    );
    report.bracketed = "framed";
    write(
      "mouse.cjs",
      [
        'const {stdin,stdout}=process;stdin.setRawMode(true);let data="";',
        'stdin.on("data",chunk=>{data+=chunk; if(!data.includes("\\r"))return;',
        'stdin.setRawMode(false);stdin.pause();stdout.write("\\x1b[?1000l\\x1b[?1006l");',
        'console.log("Mouse "+Buffer.from(data).toString("hex"));});',
        'stdout.write("\\x1b[?1006h\\x1b[?1000h");console.log("Click now");',
      ].join("\n"),
    );
    await send("node mouse.cjs");
    await line("Click now");
    await page.locator(".xterm-screen").click();
    await press("Enter");
    const mouse = (await prompt()).lines.find((s) => s.startsWith("Mouse "));
    const bytes = Buffer.from(mouse!.slice(6), "hex").toString();
    assert.match(bytes, /^\x1b\[<0;(\d+);(\d+)M\x1b\[<0;\1;\2m\r$/);
    report.mouse = "SGR press and release";
    write(
      "drag.cjs",
      [
        'const {stdin,stdout}=process;stdin.setRawMode(true);let hex="";',
        'stdin.on("data",chunk=>{hex+=chunk.toString("hex");if(!chunk.includes(13))return;',
        'stdin.setRawMode(false);stdin.pause();stdout.write("\\x1b[?1002l\\x1b[?1006l");',
        'for(const part of hex.match(/.{1,24}/g))console.log("Drag "+part);});',
        'stdout.write("\\x1b[?1006h\\x1b[?1002h");console.log("Drag ready "+stdout.columns);',
      ].join("\n"),
    );
    await send("node drag.cjs");
    const cols = await until("drag mode", async () => {
      const ready = (await grid()).lines.find((s) =>
        /^Drag ready \d+$/.test(s),
      );
      return ready && Number(ready.split(" ").at(-1));
    });
    const boxBounds = await page.locator(".xterm-screen").boundingBox();
    const rows = (await grid()).lines.length;
    const move = (col: number, row: number) =>
      page.mouse.move(
        boxBounds!.x + ((col - 0.5) * boxBounds!.width) / cols,
        boxBounds!.y + ((row - 0.5) * boxBounds!.height) / rows,
      );
    await page.keyboard.down("Control");
    try {
      await move(3, 3);
      await page.mouse.down();
      try {
        await move(8, 5);
      } finally {
        await page.mouse.up();
      }
    } finally {
      await page.keyboard.up("Control");
    }
    await press("Enter");
    const drag = (await prompt()).lines
      .filter((s) => /^Drag [0-9a-f]+$/.test(s))
      .map((s) => s.slice(5))
      .join("");
    // Control sets bit 16 and button motion adds 32. Hover must be silent.
    assert.equal(
      drag,
      Buffer.from("\x1b[<16;3;3M\x1b[<48;8;5M\x1b[<16;8;5m\r").toString("hex"),
      "SGR Control drag bytes",
    );
    report.drag = "1002 SGR Control press, motion and release";
    write(
      "image.cjs",
      'process.stdout.write("\\x1b_Ga=T,f=24,s=1,v=1,c=4,r=2;/wAA\\x1b\\\\");console.log("Image end")',
    );
    await send("node image.cjs");
    await prompt();
    await capture("parity-graphics");
    report.graphics = "Kitty RGB probe, inspect image and fallback";

    // Wait for each prompt to be rendered before scrolling it offscreen.
    // A single console repaint may otherwise coalesce the two prompt rows.
    const transport = (after: number | null) =>
      page.evaluate(async (after) => {
        const frame = await window.__TAURI_INTERNALS__.invoke(
          "session_terminal",
          {
            id: 1,
            request: { kind: "read", after },
          },
        );
        if (frame.kind !== "frame")
          throw Error("Prompt probe lost the session");
        return {
          seq: frame.seq,
          reset: frame.reset,
          rows: frame.rows,
          starts: frame.reset
            ? null
            : new TextDecoder()
                .decode(Uint8Array.from(frame.bytes))
                .split("\x1b]133;A").length - 1,
        };
      }, after);
    const beforeMarks = await transport(null);
    // Keep the cursor on the same row while ConPTY delivers each OSC.
    // A console host can forward OSC before painting earlier line feeds.
    const decoys = "\n" + "CNP> ordinary output\n".repeat(100);
    const stages = [
      "Probe ready\n",
      "\x1b]133;A\x07First marked prompt",
      decoys,
      "\x1b]133;A\x07Second marked prompt",
      decoys + "Prompt probe complete\n",
    ];
    write(
      "marks.cjs",
      [
        "const { stdin, stdout } = process; stdin.setRawMode(true);",
        "const stages = " + JSON.stringify(stages) + ";",
        'stdin.on("data", () => {',
        "  stdout.write(stages.shift());",
        "  if (!stages.length) { stdin.setRawMode(false); stdin.pause(); }",
        "});",
        "stdout.write(stages.shift());",
      ].join("\n"),
    );
    await send("node marks.cjs");
    for (const [last, cursor] of [
      ["Probe ready", ""],
      ["First marked prompt", "First marked prompt"],
      ["CNP> ordinary output", ""],
      ["Second marked prompt", "Second marked prompt"],
    ]) {
      await until("cursor after " + last, async () => {
        const g = await grid();
        return (
          g.cursor === cursor &&
          g.column === cursor.length &&
          g.lines.filter(Boolean).at(-1) === last
        );
      });
      await press("Space");
    }
    await line("Prompt probe complete");
    await prompt();
    report.promptTransport = await transport(beforeMarks.seq);
    for (const [direction, expected] of [
      ["Up", "Second marked prompt"],
      ["Up", "First marked prompt"],
      ["Down", "Second marked prompt"],
    ]) {
      await press("Control+Shift+Arrow" + direction);
      await until(
        direction + " to " + expected,
        async () => (await grid()).lines[0] === expected,
      );
    }
    await capture("parity-prompt");
    await press("Control+Shift+ArrowDown");
    await prompt();
    report.prompts = "OSC 133 prompt navigation";

    write(
      "rows.txt",
      Array.from({ length: 200 }, (_, i) => "Canopy row " + (i + 1)).join(
        "\n",
      ) + "\n",
    );
    for (const name of ["vim", "less"]) {
      const exe = git + "/" + name + ".exe";
      if (!existsSync(exe)) {
        report[name] = "unavailable: " + exe;
        console.warn("SKIP", report[name]);
        continue;
      }
      const args = name === "vim" ? "-Nu NONE -i NONE -n" : "-N -~";
      write(
        name + "-probe.cmd",
        [
          "@echo off",
          "setlocal",
          "set TERM=xterm-256color",
          "set LESSHISTFILE=-",
          '"' + exe + '" ' + args + " rows.txt",
          "if errorlevel 1 exit /b 1",
          "echo " + name + " complete",
          "",
        ].join("\r\n"),
      );
      await send(name + "-probe.cmd");
      const row = (n: number) =>
        until(name + " row " + n, async () =>
          (await grid()).lines.some((s) =>
            s.trimEnd().endsWith("Canopy row " + n),
          ),
        );
      await row(1);
      await press("Shift+G");
      await row(200);
      if (name === "vim") {
        await page.keyboard.type("iEDIT");
        await until("Vim insert", async () =>
          (await grid()).lines.some((s) => s.includes("EDITCanopy row 200")),
        );
        await press("Escape");
        await capture("parity-vim");
        await send(":q!");
      } else {
        await capture("parity-less");
        await press("q");
      }
      await line(name + " complete");
      await prompt();
      assert(!readFileSync(join(dir, "rows.txt"), "utf8").includes("EDIT"));
      report[name] = "passed";
    }
  } finally {
    writeFileSync(
      join(evidence, "parity.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
    console.log(report);
  }
}
