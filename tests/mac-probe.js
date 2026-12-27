// Runs inside the page for tests/mac-performance.mjs. Each run gives the
// state so far. The cursor of a terminal is read from its text area, which
// xterm moves in the same way with each of its renderers.
(() => {
  if (window.canopyProbe) {
    if (window.canopyProbe.phase !== "start")
      window.canopyProbe.hidden ||= document.hidden;
    return window.canopyProbe;
  }
  const report = (window.canopyProbe = { phase: "start", results: {} });
  const plan = /*PLAN*/ {};
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const pane = (id) => document.querySelector(`[data-pane="${id}"]`);
  const area = (id) => pane(id)?.querySelector("textarea");
  const call = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
  // What the panes read from the app, and how long each read took.
  let reads = [];
  const request = window.fetch;
  window.fetch = async (url, options) => {
    if (!/session_(terminal|output)/.test(String(url)))
      return request(url, options);
    const start = performance.now();
    const response = await request(url, options);
    for (const kind of ["json", "arrayBuffer"]) {
      const body = response[kind];
      response[kind] = async () => {
        const reply = await body.call(response);
        const frame =
          kind === "json"
            ? { reset: reply.reset, size: reply.bytes?.length }
            : { reset: !!new Uint8Array(reply)[0], size: reply.byteLength };
        if (frame.size !== undefined)
          reads.push({ ...frame, ms: performance.now() - start });
        return reply;
      };
    }
    return response;
  };
  // When the GPU was last asked to draw. A canvas can be in the page, empty.
  let gpuDraw = 0;
  const gl = WebGL2RenderingContext.prototype;
  const drawElements = gl.drawElementsInstanced;
  gl.drawElementsInstanced = function (...args) {
    gpuDraw = performance.now();
    return drawElements.apply(this, args);
  };
  const traffic = () => {
    const all = reads;
    reads = [];
    return {
      count: all.length,
      resets: all.filter((r) => r.reset).length,
      kilobytes: Math.round(all.reduce((sum, r) => sum + r.size, 0) / 1000),
      ms: all.length ? summary(all.map((r) => r.ms)) : {},
    };
  };
  const send = (id, data) =>
    call("session_terminal", { id, request: { kind: "input", data } });
  const act = (action) => call("pane_action", { action });
  async function until(label, test, limit = 15000) {
    const end = performance.now() + limit;
    for (;;) {
      const value = await test();
      if (value) return value;
      if (performance.now() > end)
        throw Error(
          `Timeout: ${label}, with the cursor at ${area(1)?.style.cssText} after ${(pane(1)?.querySelector(".xterm-rows") ?? pane(1))?.textContent.trim().slice(0, 200)}`,
        );
      await sleep(5);
    }
  }
  const left = (id) => parseFloat(area(id)?.style.left);
  const top = (id) => parseFloat(area(id)?.style.top);
  // After the page has drawn the next frame.
  const painted = () =>
    new Promise((done) =>
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done(performance.now());
        channel.port2.postMessage(0);
      }),
    );
  const summary = (values) => {
    const v = [...values].sort((a, b) => a - b);
    const at = (p) =>
      Math.round(100 * v[Math.min(v.length - 1, Math.floor(p * v.length))]) /
      100;
    return {
      n: v.length,
      p50: at(0.5),
      p95: at(0.95),
      max: at(1),
      mean: Math.round((100 * v.reduce((a, b) => a + b, 0)) / v.length) / 100,
    };
  };
  // The time between frames, and what the page did in each frame.
  function watch() {
    const gaps = [];
    const work = [];
    let last;
    // Frames that show output which the frame before did not have.
    let updates = 0;
    let known = 0;
    let on = true;
    const channel = new MessageChannel();
    let began;
    channel.port1.onmessage = () => work.push(performance.now() - began);
    requestAnimationFrame(function frame() {
      if (!on) return;
      began = performance.now();
      if (last) gaps.push(began - last);
      last = began;
      const output = reads.filter((read) => read.size > 9).length;
      if (output > known) updates++;
      known = output;
      channel.port2.postMessage(0);
      requestAnimationFrame(frame);
    });
    const start = performance.now();
    reads = [];
    return () => {
      on = false;
      const seconds = (performance.now() - start) / 1000;
      return {
        fps: Math.round((10 * gaps.length) / seconds) / 10,
        gap: summary(gaps),
        work: summary(work),
        updates: Math.round((10 * updates) / seconds) / 10,
        reads: traffic(),
      };
    };
  }
  async function keys(id, count) {
    const parsed = [];
    const drawn = [];
    const node = area(id);
    node.focus();
    // The cursor is after the prompt, "CNP>".
    const empty = () =>
      Math.abs(left(id) - 4 * parseFloat(node.style.width)) < 1;
    const clear = async () => {
      await send(id, "\x15");
      await until(`an empty line at ${left(id)} ${node.style.width}`, empty);
    };
    await until("the prompt", empty);
    for (let i = 0; i < count; i++) {
      // The line must not fold in a narrow pane.
      if (i && i % 20 === 0) await clear();
      await sleep(60 + ((i * 7) % 17));
      const before = left(id);
      const moved = new Promise((done, fail) => {
        const timer = setTimeout(() => fail(Error("No echo " + i)), 5000);
        const observer = new MutationObserver(() => {
          if (left(id) <= before) return;
          observer.disconnect();
          clearTimeout(timer);
          const at = performance.now();
          void painted().then((end) => done([at, end]));
        });
        observer.observe(node, { attributes: true });
      });
      const pressed = performance.now();
      for (const type of ["keydown", "keypress", "keyup"]) {
        const code = type === "keypress" ? 120 : 88;
        const event = new KeyboardEvent(type, {
          key: "x",
          code: "KeyX",
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperties(event, {
          keyCode: { value: code },
          which: { value: code },
          charCode: { value: type === "keypress" ? code : 0 },
        });
        node.dispatchEvent(event);
      }
      const [at, end] = await moved;
      parsed.push(at - pressed);
      drawn.push(end - pressed);
    }
    await clear();
    return { parsed: summary(parsed), drawn: summary(drawn) };
  }
  const phases = {
    async idle() {
      return keys(1, plan.keys);
    },
    async busy() {
      // Four panes, and an agent at work in three of them.
      await act({ kind: "create", target: 1, axis: "x" });
      const ids = await until("second pane", async () => {
        const all = [...document.querySelectorAll("[data-pane]")];
        return all.length === 2 && all.map((n) => Number(n.dataset.pane));
      });
      const other = ids.find((id) => id !== 1);
      await act({ kind: "create", target: 1, axis: "y" });
      await act({ kind: "create", target: other, axis: "y" });
      const four = await until("four panes", async () => {
        const all = [...document.querySelectorAll("[data-pane]")];
        return all.length === 4 && all.map((n) => Number(n.dataset.pane));
      });
      await sleep(2500);
      for (const id of four)
        if (id !== 1) await send(id, plan.stream + " agent\r");
      await act({ kind: "select", id: 1 });
      await sleep(2500);
      report.phase = "busy-measured";
      const stop = watch();
      const result = await keys(1, plan.keys);
      Object.assign(result, { frames: stop() });
      report.phase = "busy-over";
      for (const id of four) if (id !== 1) await act({ kind: "close", id });
      await until(
        "one pane",
        () => document.querySelectorAll("[data-pane]").length === 1,
      );
      await sleep(1500);
      return result;
    },
    async tabs() {
      // Ten tabs with text, and a visit to each of them, twice.
      const tabs = () => [...document.querySelectorAll('[role="tab"]')];
      const shown = () =>
        [...document.querySelectorAll("[data-pane]")].map((node) =>
          Number(node.dataset.pane),
        );
      for (let count = 2; count <= 10; count++) {
        const before = shown()[0];
        await act({ kind: "create", target: null, axis: null });
        await until("a new tab", () => tabs().length === count);
        tabs().at(-1).click();
        const id = await until(
          "its pane",
          () => shown()[0] !== before && shown()[0],
        );
        await until("its prompt", () => left(id) > 0);
        await send(id, `head -c 40000 '${plan.text}'\r`);
        await sleep(300);
      }
      const visit = async (index) => {
        await sleep(150);
        const before = shown()[0];
        const start = performance.now();
        tabs()[index].click();
        await until("the tab", () => shown()[0] !== before);
        const canvas = () =>
          document.querySelector(".xterm-screen > canvas:not([class])");
        let end = await painted();
        while (canvas() && gpuDraw < start) end = await painted();
        return end - start;
      };
      const all = [];
      for (let i = 0; i < 20; i++) all.push(await visit(i % 10));
      const recent = [];
      for (let i = 0; i < 20; i++) recent.push(await visit(8 + (i % 2)));
      report.phase = "tabs-over";
      await sleep(1000);
      return { all: summary(all), recent: summary(recent) };
    },
    async flood() {
      const start = performance.now();
      const stop = watch();
      const cell = parseFloat(area(1).style.width);
      const row = parseFloat(area(1).style.height);
      await send(1, `cat '${plan.text}'; printf '\\033[7;33H'; sleep 1\r`);
      await until(
        "the end of the text",
        () =>
          Math.abs(left(1) - 32 * cell) < 1 && Math.abs(top(1) - 6 * row) < 1,
      );
      const end = await painted();
      const frames = stop();
      await sleep(1500);
      return { ms: Math.round(end - start), frames };
    },
    async scroll() {
      const node = pane(1).querySelector(".xterm-screen");
      // Text above the screen, or there is nothing to scroll.
      await send(1, `head -c 400000 '${plan.text}'\r`);
      await sleep(1500);
      const box = node.getBoundingClientRect();
      const stop = watch();
      const end = performance.now() + 3000;
      let turn = 0;
      while (performance.now() < end) {
        node.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: turn++ % 120 < 60 ? -90 : 90,
            clientX: box.x + 50,
            clientY: box.y + 50,
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise(requestAnimationFrame);
      }
      return { frames: stop() };
    },
    async screen() {
      await send(1, plan.stream + " screen\r");
      await sleep(1500);
      report.phase = "screen-measured";
      const stop = watch();
      await sleep(5000);
      const frames = stop();
      report.phase = "screen-over";
      await send(1, "\x03");
      await sleep(800);
      return { frames };
    },
  };
  void (async () => {
    try {
      await until("the first pane", () => left(1) > 0);
      // A window that opens behind another one can start out of view, and
      // WebKit then draws nothing. The runner opens a new one.
      if (!(await Promise.race([painted(), sleep(3000)]))) {
        report.phase = "covered";
        return;
      }
      await call("window_zoom", {});
      await sleep(2000);
      const { clientWidth, clientHeight } =
        pane(1).querySelector(".xterm-screen");
      report.results.view = {
        clientWidth,
        clientHeight,
        devicePixelRatio,
        rows: Math.round(clientHeight / parseFloat(area(1).style.height)),
        cols: Math.round(clientWidth / parseFloat(area(1).style.width)),
        canvas: !!pane(1).querySelector(
          ".xterm-screen canvas:not(.xterm-image-layer)",
        ),
      };
      await keys(1, 10);
      const idle = watch();
      await sleep(1000);
      report.results.rest = idle();
      for (const name of plan.phases) {
        report.phase = name;
        report.results[name] = await phases[name]();
      }
      report.phase = "done";
    } catch (error) {
      report.error = `${report.phase}: ${error} ${error?.stack ?? ""}`;
      report.phase = "done";
    }
  })();
  return report;
})();
