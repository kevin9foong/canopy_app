// The picture at the top of the README, one frame at a time. shoot.mjs gives
// it screenshots of the real app, then asks for each frame by its time.
const W = 1600;
const H = 1040;

// When each thing happens, in seconds.
const GATHER = 0.7;
const ASK = 2.4;
const SEND = 4.2;
// The light of the prompt is in the mark, and goes out into the leaves.
const LIGHT = SEND + 0.45;
const GROW = LIGHT + 0.3;
const DROP = GROW + 2.4;
// The agents of the lower panes get their roles first, out of the way of the
// others.
const TURNS = [0.36, 0, 0.48, 0.12];
// Every role is on its pane, and the panes become tasks.
const SWITCH = DROP + 1.15;
export const RUN = SWITCH + 1.4;

const PROMPT = "Rate limit our API. Plan it, build it, test it, review it.";
// Each role, the agent that takes it, the pane of that agent and its task. The
// eyes under the roof are its face, as in docs/images/roadmap-personas.svg.
const roles = [
  {
    ...{ name: "Planner", agent: "Claude Code", pane: 11, task: 1 },
    rule: "Plan first. Write no code.",
    hue: "#7fbcff",
    eyes: '<path d="M23 45h.01M37 45h.01" stroke-width="8"/>',
  },
  {
    ...{ name: "Builder", agent: "Codex", pane: 12, task: 2 },
    rule: "Make small changes.",
    hue: "#b79bff",
    eyes: '<path d="M20 45h6M34 45h6" stroke-width="7"/>',
  },
  {
    ...{ name: "Tester", agent: "Gemini CLI", pane: 13, task: 3 },
    rule: "Test the edge cases.",
    hue: "#ff9a86",
    eyes: '<path d="m18 45 3 4 6-7M33 45l3 4 6-7" stroke-width="3.500"/>',
  },
  {
    ...{ name: "Reviewer", agent: "OpenCode", pane: 14, task: 4 },
    rule: "Look for mistakes.",
    hue: "#f5c96b",
    eyes: '<circle cx="21" cy="46" r="6" stroke-width="3"/><circle cx="39" cy="46" r="6" stroke-width="3"/><path d="M27 45h6" stroke-width="3"/>',
  },
];

const look = {
  ground: "#0d1117",
  ink: "#e9eff7",
  mark: "#6fdcbc",
  bar: "#1c1f25",
  edge: "#3b4350",
  label: "#aab3c2",
  shadow: "rgba(0,0,0,.75)",
};

const clamp = (x) => Math.min(1, Math.max(0, x));
const mix = (a, b, x) => a + (b - a) * x;
const smooth = (x) => ((x = clamp(x)), x * x * (3 - 2 * x));
const between = (t, from, to) => clamp((t - from) / (to - from));
// Leaves fast, then settles with a small overshoot, as a thing with weight.
const settle = (x) => {
  x = clamp(x);
  const go = smooth(x);
  return go + Math.sin(go * Math.PI) * 0.045 * x;
};

let seed = 20261228;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
  return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
};
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const blend = (a, b, x) => a.map((v, i) => mix(v, b[i], x));
const css = (c) => `rgb(${c.map(Math.round)})`;
function ramp(colours, x) {
  const at = clamp(x) * (colours.length - 1);
  const i = Math.min(colours.length - 2, Math.floor(at));
  return blend(colours[i], colours[i + 1], at - i);
}

// From the far leaves to the ones that the window lights.
const greens = ["#13231f", "#1d4a3f", "#2f8c74", "#5fd0b0", "#b4f7e0"].map(rgb);
const [ground, ink, mint, bright] = [
  look.ground,
  look.ink,
  look.mark,
  "#8ff0d2",
].map(rgb);
const hues = roles.map(({ hue }) => rgb(hue));
const tints = hues.map((hue) => [
  blend(ground, hue, 0.2),
  blend(ground, hue, 0.62),
  hue,
  blend(hue, ink, 0.45),
]);

// The lower edge of the canopy: high over the name, low at both sides.
const edge = (x) => {
  const u = Math.abs(x - W / 2) / (W / 2);
  const lumps =
    Math.sin(x * 0.011 + 1) * 20 + Math.sin(x * 0.027) * 13 * (0.4 + u);
  return 66 + 60 * u + 560 * u ** 4.2 + lumps;
};

function grow() {
  const layers = [];
  // [distance between leaves, size, how far they reach below the edge]
  for (const [gap, size, reach, depth] of [
    [21, 15, 26, 0],
    [30, 23, 0, 1],
    [46, 36, -52, 2],
  ]) {
    const leaves = [];
    const row = gap * 0.78;
    for (let y = -20, odd = 0; y < H; y += row, odd ^= 1)
      for (let x = -30 + (odd * gap) / 2; x < W + 30; x += gap) {
        const px = x + (random() - 0.5) * gap * 0.75;
        const py = y + (random() - 0.5) * row * 0.8;
        const below = py - edge(px) - reach;
        // The edge thins out instead of ending at a line.
        if (random() < smooth((below + 60) / 80) || random() < 0.1) continue;
        // No leaf hangs in the name.
        if (Math.abs(px - W / 2) < 345 && py > 76) continue;
        const u = (px - W / 2) / (W / 2);
        const shade = (random() - 0.5) * 0.24;
        leaves.push({
          x: px,
          y: py,
          size: size * mix(0.72, 1.2, random()),
          turn: u * 0.75 + (random() - 0.5) * 0.5,
          shade,
          // Which roles it is under: 1.2 is the second one, near the third.
          under: clamp(((px / W) * 4 - 0.5 + shade * 1.6) / 3) * 3,
          rim: Math.exp(-((below / 95) ** 2)),
          sway: (random() - 0.5) * 1.1,
          depth,
        });
      }
    layers.push(leaves);
  }
  return layers;
}

const make = (parent, className, html = "") => {
  const element = document.createElement("div");
  element.className = className;
  element.innerHTML = html;
  parent.append(element);
  return element;
};
const face = (role) =>
  `<svg class="face" viewBox="0 0 60 60"><path class="roof" d="M9 30 30 10l21 20" stroke-width="8"/>${role.eyes}</svg>`;

/**
 * `shots` holds the pictures of the window, and `rects` the places of its parts.
 * `run` holds the pictures of the tasks while they run, `rate` of them for each
 * second, and `ends` the time at which each task is done.
 */
export async function createHero({ shots, rects, run, rate, ends, size }) {
  const stage = document.getElementById("stage");
  for (const [key, value] of Object.entries(look))
    stage.style.setProperty("--" + key, value);
  const layers = grow();
  const doneAt = ends.map((end) => RUN + end);
  const over = RUN + run.length / rate;
  const leave = over + 2;
  const seconds = leave + 0.9;

  // The app window in the picture.
  const scale = 1300 / size.width;
  const app = { x: (W - 1300) / 2, y: 290, w: 1300, h: size.height * scale };
  const place = (r) => ({
    x: app.x + r.x * scale,
    y: app.y + r.y * scale,
    w: r.width * scale,
    h: r.height * scale,
  });
  const room = document.getElementById("room");
  const show = (element, src, r = { x: 0, y: 0 }) => {
    element.style.backgroundImage = `url(${src})`;
    element.style.backgroundSize = `${1300}px auto`;
    element.style.backgroundPosition = `${-r.x * scale}px ${-r.y * scale}px`;
  };
  const windowOf = (parent) => {
    const element = make(parent, "");
    Object.assign(element.style, {
      width: app.w + "px",
      height: app.h + "px",
      borderRadius: "16px",
    });
    return element;
  };

  const frame = windowOf(room);
  const views = {};
  for (const name of ["waits", "page", "ready", "run", "finished"]) {
    views[name] = make(frame, "shot");
    if (shots[name]) show(views[name], shots[name]);
  }
  // When all tasks are done, the app moves them down, under a heading.
  const chain = make(frame, "shot");
  const flow = place(rects.flowDone);
  const moved = (rects.flowDone.y - rects.flow.y) * scale;
  show(chain, shots.done, rects.flowDone);
  Object.assign(chain.style, {
    inset: "auto",
    left: flow.x - app.x + "px",
    top: flow.y - app.y + "px",
    width: flow.w + "px",
    height: flow.h + "px",
  });
  make(frame, "lights");

  // Each loose terminal: where it floats, and the place that it goes to.
  const loose = [
    ["claude", 11, 80, 268, 1.08, 9, 16, -5, 0.1],
    ["codex", 12, 160, 640, 1.04, -8, 18, 4, 0.22],
    ["gemini", 13, 930, 262, 1.06, 8, -17, 4, 0.16],
    ["opencode", 14, 960, 630, 1.1, -8, -16, -5, 0.28],
    ["npm run dev", "dev", 520, 480, 0.5, -6, 5, 3, 0],
  ].map(([title, from, x, y, zoom, rx, ry, rz, wait], i) => {
    const source = place(rects[from]);
    const tab = from === "dev";
    // The bar of the loose terminal goes on top of what the pane shows.
    const element = make(room, "");
    const view = make(element, "shot");
    show(view, tab ? shots.dev : shots.waits, rects[from]);
    const bar = make(element, "bar", title);
    const height = tab ? 430 : source.h;
    const goal = tab ? place(rects.row) : source;
    element.style.zIndex = 10 + [2, 3, 1, 4, 5][i];
    return {
      ...{ element, view, bar, source, height, goal, x, y, zoom, rx, ry, rz },
      ...{ wait, tab, phase: i * 1.7 },
    };
  });

  // Each pane becomes a task.
  const steps = roles.map(({ pane, task }) => {
    const element = make(room, "");
    const [from, to] = [place(rects[pane]), place(rects["task" + task])];
    const [before, after] = ["shot", "shot"].map((name) => make(element, name));
    show(before, shots.waits, rects[pane]);
    show(after, shots.ready, rects["task" + task]);
    element.style.zIndex = 20;
    return { element, before, after, from, to };
  });

  const crew = document.getElementById("crew");
  const ask = make(
    crew,
    "prompt",
    `<svg class="sign" viewBox="0 0 26 26"><path d="m7 4 11 9-11 9"/></svg>
    <span class="text"><span></span><i></i></span>
    <span class="enter"><svg viewBox="0 0 26 26"><path d="M21 5v7a4 4 0 0 1-4 4H5m5-5-5 5 5 5"/></svg></span>`,
  );
  const [typed, caret, enter] = [".text span", ".text i", ".enter"].map(
    (name) => ask.querySelector(name),
  );
  const line = { w: 820, h: 72, y: app.y + app.h - 142 };
  const wide = 310;
  const cards = roles.map((role, i) => {
    const element = make(
      crew,
      "role",
      `${face(role)}<span class="name">${role.name}</span>
      <span class="agent">${role.agent}</span><span class="rule">${role.rule}</span>`,
    );
    const tag = make(
      crew,
      "tag",
      `${face(role)}${role.name}<span>${role.agent}</span>`,
    );
    for (const one of [element, tag]) one.style.setProperty("--hue", role.hue);
    return {
      ...{ element, tag, text: element.querySelector(".rule") },
      ...{
        pane: place(rects[role.pane]),
        task: place(rects["task" + role.task]),
      },
      ...{ x: [213, 543, 1057, 1387][i], y: 226, wide: tag.offsetWidth },
    };
  });
  // Where each branch leaves the canopy. The inner ones go around the name.
  const limbsOf = [
    [150, 40, 150, 150, 213, 120],
    [462, 30, 452, 190, 543, 150],
    [1138, 30, 1148, 190, 1057, 150],
    [1450, 40, 1450, 150, 1387, 120],
  ];

  const [back, front, limbs] = ["leaves", "front", "limbs"].map((id) => {
    const context = document.getElementById(id).getContext("2d");
    context.lineCap = context.lineJoin = "round";
    return context;
  });
  // One mark of Canopy, as a leaf.
  const leafMark = (pen, x, y, s, angle, colour) => {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const at = (dx, dy) => [
      x + (dx * cos - dy * sin) * s,
      y + (dx * sin + dy * cos) * s,
    ];
    pen.lineWidth = s * 0.72;
    pen.strokeStyle = colour;
    pen.beginPath();
    pen.moveTo(...at(-1, 0.5));
    pen.lineTo(...at(0, -0.5));
    pen.lineTo(...at(1, 0.5));
    pen.stroke();
  };
  // Light goes out from a point. `on` stays after it has passed, and `flash`
  // is only at its front. A leaf that no light reaches must not change at all:
  // each leaf that moves makes the file larger.
  const spread = (t, start, x, y, leaf) => {
    if (t < start) return { on: 0, flash: 0 };
    const passed = (t - start) * 900 - Math.hypot(leaf.x - x, leaf.y - y);
    const flash = Math.exp(-((passed / (passed < 0 ? 50 : 150)) ** 2));
    return {
      on: smooth((passed + 60) / 160),
      flash: clamp((flash - 0.05) / 0.95),
    };
  };
  // The colour of a leaf under the four roles. The borders are not lines.
  const tint = (leaf, lit) => {
    const i = Math.min(2, Math.floor(leaf.under));
    const x = smooth((leaf.under - i - 0.3) / 0.4);
    return blend(ramp(tints[i], lit), ramp(tints[i + 1], lit), x);
  };
  // The A of the name, which the light of the prompt goes through.
  const heart = { x: 670, y: 130 };
  const roof = document.querySelector("#name g");

  function drawLeaves(t) {
    const formed =
      smooth(between(t, GATHER + 0.9, GATHER + 2.3)) *
      (1 - smooth(between(t, leave, seconds - 0.1)));
    back.clearRect(0, 0, W, H);
    front.clearRect(0, 0, W, H);
    for (const leaves of layers)
      for (const leaf of leaves) {
        const role = Math.round(leaf.under);
        const sent = spread(t, LIGHT, heart.x, heart.y, leaf);
        // The leaves over a role turn green when its task is done.
        const top = W * (role / 4 + 0.125);
        const ready = spread(t, doneAt[role], top, 0, leaf);
        const stir = Math.max(sent.flash * 0.8, ready.flash);
        const reach = Math.hypot((leaf.x - W / 2) * 0.62, leaf.y - 500);
        const lit =
          (0.14 + 0.62 * leaf.rim * mix(0.55, 1, formed)) *
            [0.72, 1, 1.12][leaf.depth] +
          0.3 * formed * Math.exp(-((reach / 420) ** 2)) +
          leaf.shade * (0.35 + leaf.rim);
        let colour = ramp(greens, lit);
        const own = sent.on * (1 - ready.on);
        if (own)
          colour = blend(
            colour,
            tint(leaf, lit + 0.03 + sent.flash * 0.45),
            own,
          );
        colour = blend(colour, bright, ready.flash);
        // The largest leaves hang in front of the window.
        leafMark(
          leaf.depth === 2 ? front : back,
          leaf.x,
          leaf.y - stir * 7,
          leaf.size * (1 + stir * 0.22) * 0.5,
          leaf.turn + stir * leaf.sway,
          css(colour),
        );
      }
  }

  async function drawWindow(t) {
    // It opens from its middle while the terminals arrive.
    const born = smooth(between(t, GATHER + 0.5, GATHER + 1.5));
    const gone = smooth(between(t, leave, leave + 0.35));
    const shut = 50 * (1 - born * (1 - gone));
    const { style } = frame;
    style.visibility = shut < 50 ? "visible" : "hidden";
    style.clipPath = shut ? `inset(${shut}% ${shut}% round 16px)` : "";
    style.transform = `translate(${app.x}px, ${app.y}px)`;
    const { page, ready, finished } = views;
    page.style.opacity = smooth(between(t, SWITCH, SWITCH + 0.35));
    ready.style.opacity = smooth(between(t, SWITCH + 1, SWITCH + 1.25));
    views.run.style.visibility = t >= RUN ? "visible" : "hidden";
    if (t >= RUN) {
      const at = Math.min(run.length - 1, Math.floor((t - RUN) * rate + 0.01));
      // The page has to draw the picture before shoot.mjs takes the frame.
      const picture = new Image();
      picture.src = run[at];
      await picture.decode();
      show(views.run, run[at]);
    }
    const end = t >= over;
    finished.style.visibility = chain.style.visibility = end
      ? "visible"
      : "hidden";
    chain.style.transform = `translateY(${-moved * (1 - down(t))}px)`;
  }
  // How far the done tasks have moved under their heading.
  const down = (t) => settle(between(t, over + 0.1, over + 0.65));

  function drawTerminals(t) {
    const turn = (t / seconds) * 2 * Math.PI;
    for (const one of loose) {
      const go = settle(
        between(t, GATHER + one.wait, GATHER + one.wait + 1.35),
      );
      // At the end they come back one after the other.
      const back = smooth(
        between(t, leave + 0.3 + one.wait, leave + 0.45 + one.wait),
      );
      const away = t > leave;
      const k = away ? 0 : go;
      const drift = Math.sin(turn + one.phase);
      const { source, goal, height } = one;
      const w = mix(source.w, one.tab ? source.w * 0.9 : goal.w, k);
      const h = mix(height, one.tab ? height : goal.h, k);
      // From the middle of where it floats to the middle of its place.
      const cx = mix(
        one.x + (source.w * one.zoom) / 2 + drift * 7,
        goal.x + goal.w / 2,
        k,
      );
      const cy = mix(
        one.y + (height * one.zoom) / 2 + Math.cos(turn + one.phase * 2) * 9,
        goal.y + goal.h / 2,
        k,
      );
      const zoom =
        mix(one.zoom, one.tab ? goal.w / source.w / 1.1 : 1, k) *
        (away ? mix(0.94, 1, back) : 1);
      const lift = Math.sin(clamp(k) * Math.PI) * 90;
      const tilt = 1 - k;
      const style = one.element.style;
      style.width = w + "px";
      style.height = h + "px";
      style.borderRadius = 13 * clamp(tilt + (one.tab ? 1 : 0)) + "px";
      style.transform = `translate(${cx - w / 2}px, ${cy - h / 2}px)
        translateZ(${lift}px) rotateX(${(one.rx + drift * 1.2) * tilt}deg)
        rotateY(${(one.ry + drift * 1.5) * tilt}deg)
        rotateZ(${one.rz * tilt}deg) scale(${zoom})`;
      // A tab goes into its row. A pane stays until the window has formed.
      const end = one.tab
        ? between(go, 0.72, 0.97)
        : between(t, GATHER + 1.6, GATHER + 1.75);
      style.opacity = away ? back : 1 - smooth(end);
      style.visibility = style.opacity > 0.002 ? "visible" : "hidden";
      one.bar.style.opacity = one.tab ? 1 : clamp(tilt * 1.5 - 0.2);
      one.bar.style.marginTop = one.tab ? 0 : -40 * smooth(k) + "px";
      one.view.style.top = (one.tab ? 40 : 40 * (1 - smooth(k))) + "px";
    }
  }

  const becomes = (t, i) =>
    between(t, SWITCH + i * 0.07, SWITCH + i * 0.07 + 0.8);

  // The panes shrink into their tasks.
  function drawSteps(t) {
    steps.forEach(({ element, before, after, from, to }, i) => {
      const go = settle(becomes(t, i));
      const lift = Math.sin(clamp(go) * Math.PI);
      const [x, y, w, h] = ["x", "y", "w", "h"].map((key) =>
        mix(from[key], to[key], go),
      );
      Object.assign(element.style, {
        visibility: t >= SWITCH && t < SWITCH + 1.25 ? "visible" : "hidden",
        width: w + "px",
        height: h + "px",
        borderRadius: 12 * clamp(go * 3) + "px",
        transform: `translate(${x}px, ${y}px) translateZ(${lift * 70}px)`,
        boxShadow: `0 0 0 ${1.5 * lift}px var(--edge), 0 ${22 * lift}px 34px -14px var(--shadow)`,
      });
      before.style.opacity = 1 - smooth((go - 0.25) / 0.4);
      after.style.opacity = smooth((go - 0.35) / 0.4);
    });
  }

  function drawPrompt(t) {
    const open = settle(between(t, ASK, ASK + 0.5));
    // The prompt goes before the window closes under it.
    const gone = smooth(between(t, leave - 0.3, leave));
    const press = Math.sin(between(t, SEND - 0.12, SEND + 0.2) * Math.PI);
    const w = mix(line.h, line.w, open);
    Object.assign(ask.style, {
      width: w + "px",
      visibility: t > ASK && gone < 1 ? "visible" : "hidden",
      opacity: smooth(between(t, ASK, ASK + 0.15)) * (1 - gone),
      transform: `translate(${(W - w) / 2}px, ${line.y}px) scale(${1 - press * 0.015})`,
      borderColor: t > SEND ? look.mark : look.edge,
    });
    const count = Math.round(between(t, ASK + 0.5, SEND - 0.3) * PROMPT.length);
    typed.textContent = PROMPT.slice(0, count);
    caret.style.visibility = t < SEND ? "visible" : "hidden";
    enter.style.transform = `scale(${1 - press * 0.16})`;
    enter.style.opacity = mix(0.35, 1, between(t, SEND - 0.35, SEND - 0.2));

    // Its light rises to the A of the name, which passes it on.
    const rise = between(t, SEND + 0.05, LIGHT) ** 1.6;
    if (rise > 0 && t < LIGHT + 0.12) {
      const y = mix(line.y, heart.y + 40, rise);
      const tail = Math.min(
        line.y,
        y + 190 * (1 - between(t, LIGHT, LIGHT + 0.12)),
      );
      const light = limbs.createLinearGradient(0, y, 0, tail + 1);
      light.addColorStop(0, css(bright));
      light.addColorStop(1, "rgba(111,220,188,0)");
      limbs.strokeStyle = light;
      limbs.lineWidth = 9;
      limbs.beginPath();
      limbs.moveTo(heart.x, y);
      limbs.lineTo(heart.x, tail);
      limbs.stroke();
    }
    const beat = Math.sin(
      between(t, LIGHT - 0.06, LIGHT + 0.5) ** 0.6 * Math.PI,
    );
    roof.style.transform = `translate(112px, ${-9 * beat}px)`;
    roof.style.filter = `brightness(${1 + 0.35 * beat})`;
  }

  // The canopy hands out the roles.
  function drawRoles(t) {
    const gone = smooth(between(t, leave - 0.3, leave));
    cards.forEach(
      ({ element, tag, text, pane, task, x, y, wide: tagWide }, i) => {
        const outer = i === 0 || i === 3 ? 0.14 : 0;
        const start = GROW + outer;
        const drop = DROP + TURNS[i];
        const reach = smooth(between(t, start, start + 0.55));
        const born = settle(between(t, start + 0.35, start + 0.95));
        const go = settle(between(t, drop, drop + 0.75));
        const fly = clamp(go);
        const cx = mix(x, pane.x + pane.w / 2, go);
        const cy = mix(y + 62 - (1 - born) * 34, pane.y + pane.h / 2 + 16, go);

        // The branch holds the card, stretches with it, then goes back up.
        const up = smooth(between(t, drop + 0.7, drop + 1.1));
        if (reach > 0 && up < 1) {
          const [x0, y0, x1, y1, x2, y2] = limbsOf[i];
          const top = cy - mix(62, 44, fly);
          const [a, b] = [mix(x1, mix(x0, cx, 0.35), fly), mix(x2, cx, fly)];
          const [c, d] = [
            mix(y1, mix(y0, top, 0.45), fly),
            mix(y2, mix(y0, top, 0.6), fly),
          ];
          const at = (k) => {
            const n = 1 - k;
            const w = [n ** 3, 3 * n * n * k, 3 * n * k * k, k ** 3];
            return [
              w[0] * x0 + w[1] * a + w[2] * b + w[3] * cx,
              w[0] * y0 + w[1] * c + w[2] * d + w[3] * top,
            ];
          };
          const [steps, tip] = [60, reach * (1 - up)];
          for (let k = 0; k < tip * steps; k++) {
            limbs.lineWidth = mix(11, 5, k / steps);
            limbs.strokeStyle = roles[i].hue;
            limbs.beginPath();
            limbs.moveTo(...at(k / steps));
            limbs.lineTo(...at(Math.min(tip, (k + 1) / steps)));
            limbs.stroke();
          }
        }

        // The card, until its pane becomes a task. Then only its name is left.
        const turn = settle(becomes(t, i));
        const small = smooth(turn * 3);
        const lift = Math.sin(fly * Math.PI);
        const cw = mix(wide, 262, fly);
        const ch = mix(124, 86, fly);
        const goal = {
          x: task.x + 22 + tagWide / 2,
          y: task.y + task.h + 2 + moved * (t >= over ? down(t) : 0),
        };
        const px = mix(cx, goal.x, turn);
        const py = mix(cy, goal.y, turn);
        Object.assign(element.style, {
          width: cw + "px",
          height: ch + "px",
          opacity: smooth(born * 2) * (1 - small),
          visibility: born > 0 && small < 1 ? "visible" : "hidden",
          transform: `translate(${px - cw / 2}px, ${py - ch / 2}px)
          translateZ(${lift * 110}px)
          rotateX(${(1 - born) * -55 + lift * 14}deg)
          rotateZ(${Math.sin(between(t, start + 0.4, start + 1.6) * 9) * 2.4 * (1 - between(t, start + 0.4, start + 1.6)) + lift * (i - 1.5) * -3}deg)
          scale(${mix(0.55, 1, born) * mix(1, 0.7, small)})`,
        });
        text.style.opacity = 1 - smooth(fly * 2.5);
        Object.assign(tag.style, {
          opacity: small * (1 - gone),
          visibility: small > 0 && gone < 1 ? "visible" : "hidden",
          transform: `translate(${px - tagWide / 2}px, ${py - 20}px)`,
        });
      },
    );
  }

  async function draw(t) {
    drawLeaves(t);
    await drawWindow(t);
    drawTerminals(t);
    drawSteps(t);
    limbs.clearRect(0, 0, W, H);
    drawPrompt(t);
    drawRoles(t);
  }

  /** The terminals and the tasks in one picture that does not move. */
  async function drawStill() {
    await draw(RUN + ends[0] + 0.7);
    const zoom = 0.79;
    const move = `translate(${1552 - (app.x + app.w) * zoom}px, ${1010 - (app.y + app.h) * zoom}px) scale(${zoom})`;
    room.style.transform = crew.style.transform = move;
    room.style.zIndex = 32;
    const behind = windowOf(stage);
    make(behind, "lights");
    show(behind, shots.waits);
    Object.assign(behind.style, {
      // Both windows are in front of the leaves here.
      zIndex: 31,
      transformOrigin: "0 0",
      transform: `translate(48px, 226px) scale(${zoom})`,
      backgroundColor: "var(--bar)",
      boxShadow: "0 0 0 2px var(--edge)",
    });
  }

  const pictures = Object.values(shots).map((src) => {
    const image = new Image();
    image.src = src;
    return image.decode();
  });
  await Promise.all(pictures);
  return { draw, drawStill, seconds };
}
Object.assign(window, { createHero });
