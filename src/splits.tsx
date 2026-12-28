import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "./splits.css";

type Axis = "x" | "y";
type Branch = { axis: Axis; ratio: number; first: Tree; second: Tree };
export type Tree = number | Branch;

export function leaves(tree: Tree): number[] {
  return typeof tree === "number"
    ? [tree]
    : [...leaves(tree.first), ...leaves(tree.second)];
}

function replace(tree: Tree, target: Tree, value: Tree): Tree {
  if (tree === target) return value;
  if (typeof tree === "number") return tree;
  const first = replace(tree.first, target, value);
  const second = replace(tree.second, target, value);
  return first === tree.first && second === tree.second
    ? tree
    : { ...tree, first, second };
}

export function split(tree: Tree, id: number, added: number, axis: Axis): Tree {
  return replace(tree, id, { axis, first: id, second: added, ratio: 0.5 });
}

/** Moves the divider of the innermost split that holds a pane on one
 * axis. The step is a share of that split: negative moves left or up.
 * With the size of the pane area, the divider stops where a drag stops it:
 * at the smallest size of the panes on each side. */
export function nudge(
  tree: Tree,
  id: number,
  axis: Axis,
  step: number,
  area?: Size,
): Tree {
  let found: Branch | undefined;
  const holds = (node: Tree): boolean => {
    if (typeof node === "number") return node === id;
    const inside = holds(node.first) || holds(node.second);
    if (inside && !found && node.axis === axis) found = node;
    return inside;
  };
  holds(tree);
  if (!found) return tree;
  const divider =
    area?.width && area.height
      ? layout(tree, area.width, area.height).dividers.find(
          (d) => d.node === found,
        )
      : undefined;
  if (divider)
    return resize(tree, divider, divider.position + step * divider.span);
  const ratio = Math.min(0.9, Math.max(0.1, found.ratio + step));
  return ratio === found.ratio
    ? tree
    : replace(tree, found, { ...found, ratio });
}

/** Gives the panes that share a row or a column the same share of it. */
export function equalize(tree: Tree): Tree {
  const count = (node: Tree, axis: Axis): number =>
    typeof node === "number"
      ? 1
      : node.axis === axis
        ? count(node.first, axis) + count(node.second, axis)
        : Math.max(count(node.first, axis), count(node.second, axis));
  if (typeof tree === "number") return tree;
  const first = equalize(tree.first);
  const second = equalize(tree.second);
  const share = count(tree.first, tree.axis);
  const ratio = share / (share + count(tree.second, tree.axis));
  return first === tree.first && second === tree.second && ratio === tree.ratio
    ? tree
    : { ...tree, first, second, ratio };
}

const gap = 8;
type Size = { width: number; height: number };
type Box = Size & { left: number; top: number };
type Divider = {
  node: Branch;
  path: string;
  box: Box;
  position: number;
  span: number;
  min: number;
  max: number;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function resize(tree: Tree, divider: Divider, value: number): Tree {
  const { node, min, max, span, position } = divider;
  const next = clamp(value, min, max);
  return next === position
    ? tree
    : replace(tree, node, { ...node, ratio: next / span });
}

export function layout(
  tree: Tree,
  viewportWidth: number,
  viewportHeight: number,
) {
  // Measure bottom-up so each divider reserves enough room for both subtrees.
  const sizes = new Map<Tree, Size>();
  function measure(node: Tree): Size {
    let size = { width: 160, height: 100 };
    if (typeof node !== "number") {
      const a = measure(node.first);
      const b = measure(node.second);
      size =
        node.axis === "x"
          ? {
              width: a.width + gap + b.width,
              height: Math.max(a.height, b.height),
            }
          : {
              width: Math.max(a.width, b.width),
              height: a.height + gap + b.height,
            };
    }
    sizes.set(node, size);
    return size;
  }

  const panes: (Box & { id: number })[] = [];
  const dividers: Divider[] = [];
  function place(node: Tree, box: Box, path: string) {
    if (typeof node === "number") {
      panes.push({ id: node, ...box });
      return;
    }
    const dimension = node.axis === "x" ? "width" : "height";
    const origin = node.axis === "x" ? "left" : "top";
    const span = box[dimension] - gap;
    const min = sizes.get(node.first)![dimension];
    const max = span - sizes.get(node.second)![dimension];
    const position = clamp(node.ratio * span, min, max);
    const edge = box[origin] + position;
    dividers.push({
      node,
      path,
      span,
      min,
      max,
      position,
      box: { ...box, [origin]: edge, [dimension]: gap },
    });
    place(node.first, { ...box, [dimension]: position }, path + "0");
    place(
      node.second,
      { ...box, [origin]: edge + gap, [dimension]: span - position },
      path + "1",
    );
  }
  const minimum = measure(tree);
  const width = Math.max(minimum.width, viewportWidth);
  const height = Math.max(minimum.height, viewportHeight);
  place(tree, { left: 0, top: 0, width, height }, "");
  return { width, height, minimum, panes, dividers };
}

/** The sides at which the box has panes out of view. splits.css fades them. */
function markHidden(box: HTMLElement) {
  const { scrollLeft: x, scrollTop: y } = box;
  const sides = [
    x > 1 && "left",
    x + box.clientWidth < box.scrollWidth - 1 && "right",
    y > 1 && "top",
    y + box.clientHeight < box.scrollHeight - 1 && "bottom",
  ].filter(Boolean);
  if (sides.length) box.dataset.more = sides.join(" ");
  else delete box.dataset.more;
}

type Props = {
  tree: Tree;
  onChange: (tree: Tree) => void;
  renderPane: (id: number) => ReactNode;
  onResizeEnd: () => void;
};

export function Splits({ tree, onChange, renderPane, onResizeEnd }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const grab = useRef(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = viewport.current!;
    const box = scroller.current!;
    const measure = () => {
      setSize({ width: el.clientWidth, height: el.clientHeight });
      markHidden(box);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, []);
  const { minimum, panes, dividers } = layout(tree, size.width, size.height);
  return (
    <div
      className="splits"
      ref={scroller}
      onScroll={(event) => markHidden(event.currentTarget)}
    >
      <div
        className="split-surface"
        ref={viewport}
        style={{ minWidth: minimum.width, minHeight: minimum.height }}
      >
        {panes.map(({ id, ...box }) => (
          <div key={id} className="split-pane" data-leaf={id} style={box}>
            {renderPane(id)}
          </div>
        ))}
        {dividers.map((d, index) => {
          const vertical = d.node.axis === "x";
          const offset = (event: React.PointerEvent<HTMLDivElement>) => {
            const bounds = event.currentTarget.getBoundingClientRect();
            return vertical
              ? event.clientX - bounds.left
              : event.clientY - bounds.top;
          };
          return (
            <div
              key={d.path}
              className="split-divider"
              style={d.box}
              role="separator"
              tabIndex={0}
              aria-label={`Resize split ${index + 1}`}
              aria-orientation={vertical ? "vertical" : "horizontal"}
              aria-valuemin={d.min}
              aria-valuemax={d.max}
              aria-valuenow={d.position}
              aria-valuetext={`${d.position} pixels`}
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0) return;
                event.preventDefault();
                grab.current = offset(event);
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  onChange(
                    resize(tree, d, d.position + offset(event) - grab.current),
                  );
              }}
              onLostPointerCapture={onResizeEnd}
              // As on the edge of the sidebar, a double-click undoes a drag.
              onDoubleClick={() => onChange(equalize(tree))}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === "Escape") {
                  event.preventDefault();
                  onResizeEnd();
                  return;
                }
                const back = vertical ? "ArrowLeft" : "ArrowUp";
                const forward = vertical ? "ArrowRight" : "ArrowDown";
                if (event.key !== back && event.key !== forward) return;
                event.preventDefault();
                onChange(
                  resize(tree, d, d.position + (event.key === back ? -16 : 16)),
                );
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
