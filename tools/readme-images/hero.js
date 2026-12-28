// The picture at the top of the README, one frame at a time. shoot.mjs gives
// it screenshots of the real app, then asks for each frame by its time.
const W = 1600;
const H = 1270;
const SECONDS = 13.6;

// When each thing happens, in seconds.
const GATHER = 0.7;
const ASK = 2.9;
const SEND = 5.1;
const DEAL = 8.2;
// The agents of the lower panes get their roles first, out of the way of the
// others.
const TURNS = [0.42, 0, 0.56, 0.14];
const DONE = [10, 10.35, 10.7, 11.05];
// The last result is back at the prompt.
const BLOOM = DONE[3] + 0.5;
const LEAVE = 12.8;
// The prompt has been sent, and each role is still beside it.
const STILL = SEND + 2.2;
// When a change of the picture is over. These frames are drawn whole.
const RESTS = [
  ...[GATHER + 1, GATHER + 2.2, SEND, SEND + 1.2, DEAL + 1.55, DONE[3] + 1.4],
  LEAVE,
  LEAVE + 0.35,
];

const PROMPT = "Rate limit our API. Plan it, build it, test it, review it.";
// Each role, the agent that takes it, and the pane of that agent. The eyes
// under the roof are its face, as in docs/images/roadmap-personas.svg.
const roles = [
  {
    ...{ name: "Planner", agent: "Claude Code", pane: 11 },
    rule: "Plan first. Write no code.",
    eyes: '<path d="M23 45h.01M37 45h.01" stroke-width="8"/>',
  },
  {
    ...{ name: "Builder", agent: "Codex", pane: 12 },
    rule: "Build it in small changes.",
    eyes: '<path d="M20 45h6M34 45h6" stroke-width="7"/>',
  },
  {
    ...{ name: "Tester", agent: "Gemini CLI", pane: 13 },
    rule: "Test the edge cases.",
    eyes: '<path d="m18 45 3 4 6-7M33 45l3 4 6-7" stroke-width="3.500"/>',
  },
  {
    ...{ name: "Reviewer", agent: "OpenCode", pane: 14 },
    rule: "Look for mistakes.",
    eyes: '<circle cx="21" cy="46" r="6" stroke-width="3"/><circle cx="39" cy="46" r="6" stroke-width="3"/><path d="M27 45h6" stroke-width="3"/>',
  },
];

const themes = {
  dark: {
    ground: "#0d1117",
    ink: "#e9eff7",
    mark: "#6fdcbc",
    bar: "#1c1f25",
    edge: "#3b4350",
    label: "#aab3c2",
    shadow: "rgba(0,0,0,.75)",
    // From the far leaves to the ones that the window lights.
    leaves: ["#13231f", "#1d4a3f", "#2f8c74", "#5fd0b0", "#b4f7e0"],
    done: "#8ff0d2",
    // One for each role.
    hues: ["#7fbcff", "#b79bff", "#ff9a86", "#f5c96b"],
  },
  light: {
    ground: "#ffffff",
    ink: "#1c2430",
    mark: "#27a883",
    bar: "#eef2f7",
    edge: "#c3ceda",
    label: "#566273",
    shadow: "rgba(40,60,80,.32)",
    leaves: ["#eaf6f2", "#c5e8dc", "#86cfb7", "#3fae8d", "#15795f"],
    done: "#0a5f49",
    hues: ["#2b7fd9", "#7a55d6", "#de5b40", "#c98a10"],
  },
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

// The lower edge of the canopy: high over the name, low at both sides.
const edge = (x) => {
  const u = Math.abs(x - W / 2) / (W / 2);
  const lumps =
    Math.sin(x * 0.011 + 1) * 20 + Math.sin(x * 0.027) * 13 * (0.4 + u);
  return 78 + 60 * u + 640 * u ** 4.2 + lumps;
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
        if (Math.abs(px - W / 2) < 300 && py > 92) continue;
        const u = (px - W / 2) / (W / 2);
        leaves.push({
          x: px,
          y: py,
          size: size * mix(0.72, 1.2, random()),
          turn: u * 0.75 + (random() - 0.5) * 0.5,
          shade: (random() - 0.5) * 0.24,
          rim: Math.exp(-((below / 95) ** 2)),
          sway: (random() - 0.5) * 1.1,
          depth,
        });
      }
    layers.push(leaves);
  }
  return layers;
}

export function createHero({ theme, shots, rects, size }) {
  const look = themes[theme];
  const stage = document.getElementById("stage");
  for (const key of ["ground", "ink", "mark", "bar", "edge", "label", "shadow"])
    stage.style.setProperty("--" + key, look[key]);
  const colours = look.leaves.map(rgb);
  const done = rgb(look.done);
  // The leaves over a role take its colour, from the far ones to the lit ones.
  const hues = look.hues.map(rgb);
  const tints = hues.map((hue) => [
    blend(rgb(look.ground), hue, 0.2),
    blend(rgb(look.ground), hue, 0.62),
    hue,
    blend(hue, rgb(look.ink), 0.45),
  ]);
  const layers = grow();

  // The app window in the picture.
  const scale = 1300 / size.width;
  const app = { x: (W - 1300) / 2, y: 524, w: 1300, h: size.height * scale };
  const place = (r) => ({
    x: app.x + r.x * scale,
    y: app.y + r.y * scale,
    w: r.width * scale,
    h: r.height * scale,
  });
  const room = document.getElementById("room");
  const box = (className) => {
    const element = document.createElement("div");
    const add = (name, text = "") => {
      const child = document.createElement("div");
      child.className = name;
      child.textContent = text;
      element.append(child);
      return child;
    };
    if (className) element.className = className;
    room.append(element);
    return { element, add };
  };
  const show = (element, shot, r = { x: 0, y: 0 }) => {
    element.style.backgroundImage = `url(${shots[shot]})`;
    element.style.backgroundSize = `${1300}px auto`;
    element.style.backgroundPosition = `${-r.x * scale}px ${-r.y * scale}px`;
  };

  const frame = box();
  show(frame.add("shot"), "waits");
  Object.assign(frame.element.style, {
    width: app.w + "px",
    height: app.h + "px",
    borderRadius: "16px",
  });
  // Each pane goes on by itself, so its pictures lie over the window.
  const panes = roles.map(({ pane }) =>
    ["works", "done"].map((name) => {
      const view = frame.add("pane");
      const { x, y, w, h } = place(rects[pane]);
      show(view, name, rects[pane]);
      Object.assign(view.style, {
        ...{ position: "absolute", backgroundRepeat: "no-repeat" },
        ...{ left: x - app.x + "px", top: y - app.y + "px" },
        ...{ width: w + "px", height: h + "px" },
      });
      return view;
    }),
  );
  frame.add("lights");

  // Each loose terminal: where it floats, and the place that it goes to.
  const loose = [
    ["claude", "waits", 11, 130, 340, 1.12, 9, 16, -5, 0.1],
    ["codex", "waits", 12, 150, 800, 1.06, -8, 18, 4, 0.22],
    ["gemini", "waits", 13, 930, 320, 1.08, 8, -17, 4, 0.16],
    ["opencode", "waits", 14, 960, 780, 1.14, -8, -16, -5, 0.28],
    ["npm run dev", "dev", "dev", 520, 610, 0.5, -6, 5, 3, 0],
  ].map(([title, shot, from, x, y, zoom, rx, ry, rz, wait], i) => {
    const source = place(rects[from]);
    const tab = from === "dev";
    // The bar of the loose terminal goes on top of what the pane shows.
    const { element, add } = box();
    const view = add("shot");
    show(view, shot, rects[from]);
    const bar = add("bar", title);
    const height = tab ? 430 : source.h;
    const goal = tab ? place(rects.row) : source;
    return {
      ...{ element, view, bar, source, height, goal, x, y, zoom, rx, ry, rz },
      ...{ wait, tab, phase: i * 1.7 },
    };
  });
  const order = [2, 3, 1, 4, 5];
  loose.forEach((one, i) => (one.element.style.zIndex = 10 + order[i]));

  const crew = document.getElementById("crew");
  const put = (className, html) => {
    const element = document.createElement("div");
    element.className = className;
    element.innerHTML = html;
    crew.append(element);
    return element;
  };
  const ask = put(
    "prompt",
    `<svg class="sign" viewBox="0 0 26 26"><path d="m7 4 11 9-11 9"/></svg>
    <span class="text"><span></span><i></i></span>
    <span class="enter"><svg viewBox="0 0 26 26"><path d="M21 5v7a4 4 0 0 1-4 4H5m5-5-5 5 5 5"/></svg></span>`,
  );
  const [typed, caret, enter] = [".text span", ".text i", ".enter"].map(
    (name) => ask.querySelector(name),
  );
  const line = { w: 820, h: 72, y: 240 };
  const wide = 348;
  const cards = roles.map(({ name, agent, rule, eyes, pane }, i) => {
    const element = put(
      "role",
      `<svg class="face" viewBox="0 0 60 60"><path class="roof" d="M9 30 30 10l21 20" stroke-width="8"/>${eyes}</svg>
      <span class="name">${name}</span><span class="agent">${agent}</span>
      <span class="rule">${rule}</span>
      <svg class="tick" viewBox="0 0 36 36"><path d="m8 19 7 7 14-16"/></svg>`,
    );
    element.style.setProperty("--hue", look.hues[i]);
    const [text, tick] = [".rule", ".tick"].map((name) =>
      element.querySelector(name),
    );
    const goal = place(rects[pane]);
    const x = W / 2 + (i - 1.5) * (wide + 22);
    return { element, text, tick, goal, x, y: 388 };
  });

  const [back, front, limbs] = ["leaves", "front", "limbs"].map((id) => {
    const context = document.getElementById(id).getContext("2d");
    context.lineCap = context.lineJoin = "round";
    return context;
  });
  // One mark of Canopy, as a leaf.
  const mark = (pen, x, y, s, angle, colour) => {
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
    const passed = (t - start) * 900 - Math.hypot(leaf.x - x, leaf.y - y);
    if (t < start) return { on: 0, flash: 0 };
    const flash = Math.exp(-((passed / (passed < 0 ? 50 : 150)) ** 2));
    return {
      on: smooth((passed + 60) / 160),
      flash: clamp((flash - 0.05) / 0.95),
    };
  };
  // The colour of a leaf under the four roles. The borders are not lines.
  const tint = (leaf, lit) => {
    const at = Math.min(
      2.999,
      Math.max(0, (leaf.x / W) * 4 - 0.5 + leaf.shade * 1.6),
    );
    const i = Math.floor(at);
    const x = smooth((at - i - 0.3) / 0.4);
    return blend(ramp(tints[i], lit), ramp(tints[i + 1], lit), x);
  };
  const curve = (from, to, x) => {
    const middle = (from.y + to.y) / 2;
    const [a, b, c, d] = [
      (1 - x) ** 3,
      3 * x * (1 - x) ** 2,
      3 * x * x * (1 - x),
      x ** 3,
    ];
    return {
      x: (a + b) * from.x + (c + d) * to.x,
      y: a * from.y + (b + c) * middle + d * to.y,
    };
  };

  // The prompt, its branches, and the roles from there to their panes.
  function drawCrew(t) {
    limbs.clearRect(0, 0, W, H);
    const open = settle(between(t, ASK, ASK + 0.55));
    // The roles go before the window closes under them.
    const gone = smooth(between(t, LEAVE - 0.3, LEAVE));
    const press = Math.sin(between(t, SEND - 0.12, SEND + 0.2) * Math.PI);
    const w = mix(line.h, line.w, open);
    Object.assign(ask.style, {
      width: w + "px",
      visibility: t > ASK && gone < 1 ? "visible" : "hidden",
      opacity: smooth(between(t, ASK, ASK + 0.15)) * (1 - gone),
      transform: `translate(${(W - w) / 2}px, ${line.y}px) scale(${1 - press * 0.015})`,
      borderColor: t > SEND ? look.mark : look.edge,
    });
    const count = Math.round(between(t, ASK + 0.6, SEND - 0.4) * PROMPT.length);
    typed.textContent = PROMPT.slice(0, count);
    caret.style.visibility = t < SEND ? "visible" : "hidden";
    enter.style.transform = `scale(${1 - press * 0.16})`;
    enter.style.opacity = mix(0.35, 1, between(t, SEND - 0.45, SEND - 0.3));

    cards.forEach(({ element, text, tick, goal, x, y }, i) => {
      const outer = Math.abs(i - 1.5) - 0.5;
      const start = SEND + 0.1 + outer * 0.12;
      const deal = DEAL + TURNS[i];
      const reach = smooth(between(t, start, start + 0.6));
      const leave = smooth(between(t, deal, deal + 0.45));
      // The branch grows from the prompt to the role. After the role has left,
      // it goes on to the window, and brings the result back.
      if (reach > 0 && gone < 1) {
        const from = { x: W / 2 + (i - 1.5) * 90, y: line.y + line.h };
        const to = {
          x: mix(x, goal.x + goal.w * (i % 2 ? 0.66 : 0.34), leave),
          y: mix(y + 4, app.y - 1, leave),
        };
        const back = between(t, DONE[i], DONE[i] + 0.5);
        const hue = (at) => {
          const own = blend(rgb(look.mark), hues[i], smooth(at * 2.2));
          return blend(own, rgb(look.mark), smooth((at - 1 + back * 1.3) * 4));
        };
        const steps = 48;
        limbs.globalAlpha = 1 - gone;
        for (let k = 0; k < reach * steps; k++) {
          const [a, b] = [k / steps, Math.min(reach, (k + 1) / steps)];
          const [p, q] = [curve(from, to, a), curve(from, to, b)];
          limbs.lineWidth = mix(9, 5, a);
          limbs.strokeStyle = css(hue(a));
          limbs.beginPath();
          limbs.moveTo(p.x, p.y);
          limbs.lineTo(q.x, q.y);
          limbs.stroke();
        }
        if (back > 0 && back < 1) {
          const { x, y } = curve(from, to, 1 - smooth(back));
          limbs.fillStyle = look.done;
          limbs.beginPath();
          limbs.arc(x, y, 11, 0, 7);
          limbs.fill();
        }
        limbs.globalAlpha = 1;
      }
      const born = settle(between(t, start + 0.42, start + 0.95));
      const go = settle(between(t, deal, deal + 0.85));
      const fly = clamp(go);
      const cw = mix(wide, 286, fly);
      const ch = mix(124, 84, fly);
      const zoom = mix(0.5, 1, born) * mix(1, 0.86, fly);
      // From under its branch to the lower right corner of its pane.
      const cx = mix(x, goal.x + goal.w - 16 - (286 * 0.86) / 2, go);
      const cy = mix(
        y + 62 - (1 - born) * 40,
        goal.y + goal.h - 16 - (84 * 0.86) / 2,
        go,
      );
      const lift = Math.sin(fly * Math.PI);
      Object.assign(element.style, {
        ...{ width: cw + "px", height: ch + "px" },
        opacity: smooth(born * 2) * (1 - gone),
        visibility: born > 0 && gone < 1 ? "visible" : "hidden",
        transform: `translate(${cx - cw / 2}px, ${cy - ch / 2}px)
          translateZ(${lift * 130}px) rotateX(${(1 - born) * -50 + lift * 16}deg)
          rotateZ(${lift * (i - 1.5) * -3}deg) scale(${zoom})`,
      });
      text.style.opacity = 1 - smooth(fly * 2.5);
      const ticked = settle(between(t, DONE[i], DONE[i] + 0.35));
      tick.style.opacity = clamp(ticked * 2);
      tick.style.transform = `scale(${mix(0.4, 1, ticked)})`;
      const landed = between(t, deal + 0.75, deal + 0.95);
      panes[i][0].style.opacity = smooth(landed) * (1 - gone);
      panes[i][1].style.opacity =
        smooth(between(t, DONE[i] - 0.1, DONE[i] + 0.1)) * (1 - gone);
    });
  }

  function draw(t) {
    const turn = (t / SECONDS) * 2 * Math.PI;
    const formed =
      smooth(between(t, GATHER + 0.9, GATHER + 2.3)) *
      (1 - smooth(between(t, LEAVE, SECONDS - 0.1)));
    back.clearRect(0, 0, W, H);
    front.clearRect(0, 0, W, H);
    for (const leaves of layers)
      for (const leaf of leaves) {
        const sent = spread(t, SEND, W / 2, line.y, leaf);
        const over = spread(t, BLOOM, W / 2, line.y, leaf);
        const stir = Math.max(sent.flash * 0.8, over.flash);
        const reach = Math.hypot((leaf.x - W / 2) * 0.62, leaf.y - 560);
        const lit =
          (0.14 + 0.62 * leaf.rim * mix(0.55, 1, formed)) *
            [0.72, 1, 1.12][leaf.depth] +
          0.3 * formed * Math.exp(-((reach / 420) ** 2)) +
          leaf.shade * (0.35 + leaf.rim);
        let colour = ramp(colours, lit);
        const role = sent.on * (1 - over.on);
        if (role)
          colour = blend(
            colour,
            tint(leaf, lit + 0.03 + sent.flash * 0.45),
            role,
          );
        colour = blend(colour, done, over.flash);
        // The largest leaves hang in front of the window.
        mark(
          leaf.depth === 2 ? front : back,
          leaf.x,
          leaf.y - stir * 7,
          leaf.size * (1 + stir * 0.22) * 0.5,
          leaf.turn + stir * leaf.sway,
          css(colour),
        );
      }

    // The window opens from its middle while the terminals arrive.
    const born = smooth(between(t, GATHER + 0.5, GATHER + 1.5));
    const gone = smooth(between(t, LEAVE, LEAVE + 0.35));
    const shut = 50 * (1 - born * (1 - gone));
    const { style } = frame.element;
    style.visibility = shut < 50 ? "visible" : "hidden";
    style.clipPath = shut ? `inset(${shut}% ${shut}% round 16px)` : "";
    style.transform = `translate(${app.x}px, ${app.y}px)`;
    drawCrew(t);

    for (const one of loose) {
      const go = settle(
        between(t, GATHER + one.wait, GATHER + one.wait + 1.35),
      );
      // At the end they come back one after the other.
      const back = smooth(
        between(t, LEAVE + 0.3 + one.wait, LEAVE + 0.45 + one.wait),
      );
      const away = t > LEAVE;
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
        : between(t, GATHER + 1.75, GATHER + 1.95);
      style.opacity = away ? back : 1 - smooth(end);
      style.visibility = style.opacity > 0.002 ? "visible" : "hidden";
      one.bar.style.opacity = one.tab ? 1 : clamp(tilt * 1.5 - 0.2);
      one.bar.style.marginTop = one.tab ? 0 : -40 * smooth(k) + "px";
      one.view.style.top = (one.tab ? 40 : 40 * (1 - smooth(k))) + "px";
    }
  }
  return Promise.all(
    Object.values(shots).map((src) => {
      const image = new Image();
      image.src = src;
      return image.decode();
    }),
  ).then(() => ({ draw, seconds: SECONDS, rests: RESTS, still: STILL }));
}
Object.assign(window, { createHero });
