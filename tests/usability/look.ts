// What a person cannot read, reach or press on the page as it is now. This
// function runs in the page, so it uses nothing from outside itself.
export function look() {
  const control =
    "button, a[href], input, select, textarea, summary, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=tab], [role=option], [role=switch], [role=checkbox], [role=radio], [role=separator][tabindex]";
  // A program chooses the text and the colours inside a terminal.
  const theirs = (el: Element) => !!el.closest(".xterm");
  // One line of a result on a card. The card opens the whole of it.
  const excerpt = (el: Element) => !!el.closest(".step-line");
  const seen = (el: Element) => {
    const box = el.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      box.right > 0 &&
      box.bottom > 0 &&
      box.left < innerWidth &&
      box.top < innerHeight &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    );
  };
  // The part of an element that no box around it cuts off, or null.
  const shown = (el: Element) => {
    let { left, top, right, bottom } = el.getBoundingClientRect();
    for (let box = el.parentElement; box; box = box.parentElement) {
      if (getComputedStyle(box).overflow === "visible") continue;
      const edge = box.getBoundingClientRect();
      left = Math.max(left, edge.left);
      top = Math.max(top, edge.top);
      right = Math.min(right, edge.right);
      bottom = Math.min(bottom, edge.bottom);
    }
    return right - left > 1 && bottom - top > 1
      ? { left, top, right, bottom }
      : null;
  };
  const words = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 60);
  const name = (el: Element) =>
    words(
      el.getAttribute("aria-label") ||
        [...((el as HTMLInputElement).labels ?? [])]
          .map((label) => label.innerText)
          .join(" ") ||
        (el.getAttribute("aria-labelledby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id)?.innerText ?? "")
          .join(" ") ||
        (el as HTMLElement).innerText ||
        (el as HTMLElement).title ||
        "",
    );
  const where = (el: Element) => {
    const kind = el.classList[0] ? "." + el.classList[0] : "";
    return `${el.tagName.toLowerCase()}${kind} "${name(el)}"`;
  };

  // Colours, through a canvas, so that any CSS colour works.
  const brush = new OffscreenCanvas(1, 1).getContext("2d", {
    willReadFrequently: true,
  });
  const known = new Map();
  const rgba = (colour: string) => {
    if (!known.has(colour)) {
      brush!.clearRect(0, 0, 1, 1);
      brush!.fillStyle = colour;
      brush!.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = brush!.getImageData(0, 0, 1, 1).data;
      known.set(colour, [r, g, b, a / 255]);
    }
    return known.get(colour);
  };
  const over = ([r, g, b, a]: number[], [x, y, z]: number[]) => [
    r * a + x * (1 - a),
    g * a + y * (1 - a),
    b * a + z * (1 - a),
  ];
  const light = (colour: number[]) => {
    const [r, g, b] = colour.map((part) => {
      const share = part / 255;
      return share <= 0.04045
        ? share / 12.92
        : ((share + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (one: number[], two: number[]) => {
    const [high, low] = [light(one), light(two)].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
  };
  // The colour behind an element, and how much of its own colour shows.
  const behind = (el: Element) => {
    const layers = [];
    let opacity = 1;
    for (let at: Element | null = el; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.backgroundImage !== "none") return null;
      opacity *= Number(style.opacity);
      const colour = rgba(style.backgroundColor);
      if (colour[3]) layers.push(colour);
      if (colour[3] === 1) break;
    }
    let colour = [255, 255, 255];
    for (const layer of layers.reverse()) colour = over(layer, colour);
    return { colour, opacity };
  };

  const misses: Record<string, string[]> = {
    contrast: [],
    target: [],
    cut: [],
    unnamed: [],
    covered: [],
  };
  const off = (el: Element) =>
    !!el.closest(":disabled, [aria-disabled=true], [aria-hidden=true]");

  // The names of a table stay in view as a copy, which moves to the side with
  // the table under it. The copy is not cut when the table really moves it.
  const follows = (box: Element) => {
    const table = box.closest("[inert]")?.nextElementSibling;
    if (!table || !/auto|scroll/.test(getComputedStyle(table).overflowX))
      return false;
    return (
      Math.abs(table.scrollWidth - box.scrollWidth) <= 1 &&
      Math.abs(table.scrollLeft - box.scrollLeft) <= 1
    );
  };

  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts = new Set<HTMLElement>();
  while (walk.nextNode())
    if ((walk.currentNode as Text).data.trim())
      texts.add(walk.currentNode.parentElement!);
  for (const el of texts) {
    if (theirs(el) || !seen(el) || !shown(el) || off(el)) continue;
    if (el.closest("svg")) continue;
    const style = getComputedStyle(el);
    const back = behind(el);
    if (back) {
      const [r, g, b, a] = rgba(style.color);
      const ratio = contrast(
        over([r, g, b, a * back.opacity], back.colour),
        back.colour,
      );
      const size = parseFloat(style.fontSize);
      const large =
        size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5))
        misses.contrast.push(`${where(el)} ${ratio.toFixed(2)}:1`);
    }
    if (excerpt(el)) continue;
    // Cut text is fine when a person can still read all of it: a tooltip has
    // it, or the box scrolls.
    for (
      let box: HTMLElement | null = el;
      box && box !== document.body;
      box = box.parentElement
    ) {
      const { overflowX, overflowY } = getComputedStyle(box);
      const wide =
        box.scrollWidth > box.clientWidth + 1 && overflowX !== "visible";
      const tall =
        box.scrollHeight > box.clientHeight + 3 && overflowY !== "visible";
      if (/auto|scroll/.test(overflowX + overflowY)) break;
      if (follows(box)) break;
      if (!wide && !tall) continue;
      if (
        !el.closest<HTMLElement>("[title]")?.title &&
        !box.querySelector("[title]")
      )
        misses.cut.push(where(box));
      break;
    }
  }

  const controls = [...document.querySelectorAll(control)].filter(
    (el) => !theirs(el) && seen(el) && !el.closest("[inert]"),
  );
  const boxes = new Map(controls.map((el) => [el, el.getBoundingClientRect()]));
  const belongs = (hit: Element | null, el: Element) =>
    !!hit &&
    (el.contains(hit) ||
      (hit.contains(el) === false &&
        [...((el as HTMLInputElement).labels ?? [])].some((l) =>
          l.contains(hit),
        )));
  for (const el of controls) {
    const box = boxes.get(el);
    const part = shown(el);
    if (!part) continue;
    if (!name(el) && !el.getAttribute("placeholder"))
      misses.unnamed.push(where(el));
    const inside = [
      [part.left + 2, part.top + 2],
      [part.right - 2, part.top + 2],
      [part.left + 2, part.bottom - 2],
      [part.right - 2, part.bottom - 2],
    ].some(([x, y]: number[]) => belongs(document.elementFromPoint(x, y), el));
    const x = (part.left + part.right) / 2;
    const y = (part.top + part.bottom) / 2;
    const top = document.elementFromPoint(x, y);
    // A menu, a dialog or a small box that a person opened lies over the page.
    if (top?.closest("[role=menu], [role=dialog], dialog form, dialog aside")) {
      if (!belongs(top, el)) continue;
    }
    if (!belongs(top, el)) {
      // A panel over the whole control hides it, and nobody aims at it.
      if (inside) misses.covered.push(where(el));
      continue;
    }
    // WCAG 2.5.8: 24 by 24 pixels, or a circle of 24 pixels around it that
    // meets no other control. A link in a sentence is free.
    if (box!.width >= 23.5 && box!.height >= 23.5) continue;
    // A line between two areas is thin on every platform, and has keys.
    if (el.matches("[role=separator]")) continue;
    if (el.matches("a") && getComputedStyle(el).display === "inline") continue;
    const reach = [
      [x - 11.5, y],
      [x + 11.5, y],
      [x, y - 11.5],
      [x, y + 11.5],
    ].every(([x, y]: number[]) => belongs(document.elementFromPoint(x, y), el));
    if (reach) continue;
    const near = controls.some((other) => {
      if (other === el || other.contains(el) || el.contains(other))
        return false;
      const { left, top, right, bottom } = boxes.get(other)!;
      const dx = Math.max(left - x, 0, x - right);
      const dy = Math.max(top - y, 0, y - bottom);
      return Math.hypot(dx, dy) < 12;
    });
    if (near)
      misses.target.push(
        `${where(el)} ${Math.round(box!.width)}x${Math.round(box!.height)}`,
      );
  }

  const { scrollWidth } = document.scrollingElement!;
  return {
    ...Object.fromEntries(
      Object.entries(misses).map(([kind, list]) => [kind, [...new Set(list)]]),
    ),
    sideways: scrollWidth > innerWidth ? [`page is ${scrollWidth} wide`] : [],
  };
}
