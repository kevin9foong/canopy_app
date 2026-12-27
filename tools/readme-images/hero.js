// The picture at the top of the README, one frame at a time. shoot.mjs gives
// it screenshots of the real app, then asks for each frame by its time.
const W = 1600;
const H = 1140;
const SECONDS = 11.2;

// When each thing happens, in seconds.
const GATHER = 0.9;
const BELL = 3.9;
const ANSWER = 6.2;
const APPROVED = 7.9;
const LEAVE = 10.2;
// When a change of the window is over. These frames are drawn whole.
const RESTS = [
  ...[GATHER + 1, GATHER + 2.3, BELL + 0.25, ANSWER + 0.25, APPROVED + 0.25],
  LEAVE + 0.4,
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
    near: "#0a0e13",
    bell: "#f5c26b",
    done: "#8ff0d2",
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
    near: "#d5eee5",
    bell: "#e79a1c",
    done: "#0a5f49",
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
  return 128 + 40 * u + 620 * u ** 4.2 + lumps;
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
  const [bell, done] = [look.bell, look.done].map(rgb);
  const layers = grow();

  // The app window in the picture.
  const scale = 1300 / size.width;
  const app = { x: (W - 1300) / 2, y: 352, w: 1300, h: size.height * scale };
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
  const views = ["calm", "bell", "question", "approved"].map((name) => {
    const view = frame.add("shot");
    show(view, name);
    return view;
  });
  frame.add("lights");
  Object.assign(frame.element.style, {
    width: app.w + "px",
    height: app.h + "px",
    borderRadius: "16px",
  });

  // Each loose terminal: where it floats, and the place that it goes to.
  const loose = [
    ["claude", "calm", "claude", 90, 470, 1.02, 9, 16, -5, 0.1],
    ["npm run dev", "calm", "dev", 1010, 400, 1.05, -7, -20, 5, 0.22],
    ["npm test", "calm", "test", 1050, 760, 0.98, 10, -17, -4, 0.34],
    ["codex", "question", "codex", 560, 700, 0.62, -9, 6, 4, 0],
    ["npm run build", "build", "codex", 640, 390, 0.44, 8, -5, -3, 0.16],
  ].map(([title, shot, from, x, y, zoom, rx, ry, rz, wait], i) => {
    const source = place(rects[from]);
    // The bar of the loose terminal goes on top of what the pane shows.
    const { element, add } = box();
    const view = add("shot");
    show(view, shot, rects[from]);
    const bar = add("bar", title);
    const height = Math.min(source.h, i < 3 ? 400 : 430);
    const goal =
      i < 3 ? source : place(i === 3 ? rects.codexRow : rects.buildRow);
    return {
      ...{ element, view, bar, source, height, goal, x, y, zoom, rx, ry, rz },
      ...{ wait, tab: i >= 3, phase: i * 1.7 },
    };
  });
  const order = [2, 3, 5, 4, 1];
  loose.forEach((one, i) => (one.element.style.zIndex = 10 + order[i]));

  const [back, front] = ["leaves", "front"].map((id) => {
    const context = document.getElementById(id).getContext("2d");
    context.lineCap = context.lineJoin = "round";
    return context;
  });
  const row = place(rects.codexRow);
  const source = { x: row.x + 26, y: row.y + row.h / 2 };
  // A leaf that no wave reaches must not change at all: each leaf that moves
  // makes the file larger.
  const ripple = (t, start, leaf) => {
    const age = t - start;
    if (age < 0 || age > 2.4) return 0;
    const far = Math.hypot(leaf.x - source.x, leaf.y - source.y);
    const at = age * 880;
    const width = far > at ? 60 : 190;
    const strength =
      Math.exp(-(((far - at) / width) ** 2)) * (1 - smooth((age - 0.5) / 1.9));
    return clamp((strength - 0.05) / 0.95);
  };

  function draw(t) {
    const turn = (t / SECONDS) * 2 * Math.PI;
    const formed =
      smooth(between(t, GATHER + 0.9, GATHER + 2.3)) *
      (1 - smooth(between(t, LEAVE, SECONDS - 0.1)));
    back.clearRect(0, 0, W, H);
    front.clearRect(0, 0, W, H);
    for (const leaves of layers)
      for (const leaf of leaves) {
        const amber = ripple(t, BELL, leaf);
        const mint = ripple(t, APPROVED, leaf);
        const stir = Math.max(amber, mint);
        const reach = Math.hypot((leaf.x - W / 2) * 0.62, leaf.y - 560);
        const lit =
          (0.14 + 0.62 * leaf.rim * mix(0.55, 1, formed)) *
            [0.72, 1, 1.12][leaf.depth] +
          0.3 * formed * Math.exp(-((reach / 420) ** 2)) +
          leaf.shade * (0.35 + leaf.rim);
        let colour = ramp(colours, lit);
        colour = blend(colour, bell, clamp(amber * 1.15));
        colour = blend(colour, done, clamp(mint));
        const s = leaf.size * (1 + stir * 0.22) * 0.5;
        // The largest leaves hang in front of the window.
        const pen = leaf.depth === 2 ? front : back;
        const angle = leaf.turn + stir * leaf.sway;
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        const at = (x, y) => [
          leaf.x + (x * cos - y * sin) * s,
          leaf.y + (x * sin + y * cos) * s - stir * 7,
        ];
        pen.lineWidth = s * 0.72;
        pen.strokeStyle = css(colour);
        pen.beginPath();
        pen.moveTo(...at(-1, 0.5));
        pen.lineTo(...at(0, -0.5));
        pen.lineTo(...at(1, 0.5));
        pen.stroke();
      }

    // The window opens from its middle while the terminals arrive.
    const born = smooth(between(t, GATHER + 0.5, GATHER + 1.5));
    const gone = smooth(between(t, LEAVE, LEAVE + 0.35));
    const shut = 50 * (1 - born * (1 - gone));
    const { style } = frame.element;
    style.visibility = shut < 50 ? "visible" : "hidden";
    style.clipPath = shut ? `inset(${shut}% ${shut}% round 16px)` : "";
    style.transform = `translate(${app.x}px, ${app.y}px)`;
    const fade = (from) => smooth(between(t, from, from + 0.15));
    [1, fade(BELL), fade(ANSWER), fade(APPROVED)].forEach((opacity, i) => {
      views[i].style.opacity = opacity;
    });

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
  ).then(() => ({ draw, seconds: SECONDS, rests: RESTS }));
}
Object.assign(window, { createHero });
