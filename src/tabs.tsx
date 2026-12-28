import type { BellV1 } from "./catalog";
import { listKeys } from "./navigation";
import { useLayoutEffect, useRef, useState } from "react";
import "./tabs.css";

/** The middle button closes a tab. Without this, its press takes the keys from
 * the terminal, and on Windows it can scroll the list in place of the click. */
export const keepMiddlePress = (event: React.MouseEvent) => {
  if (event.button === 1) event.preventDefault();
};

export type Tab = {
  id: number;
  label: string;
  /** What tells it from another tab of the same name. */
  place?: string;
  /** The folder of the shell, or the title behind a name. */
  detail?: string;
  /** The folder of its project. */
  path?: string;
  current: boolean;
  /** An agent or a command in the tab works. */
  working: boolean;
  /** Work in the tab is done and waits to be seen. */
  done: boolean;
  /** A program in the tab waits for a person, or rang the bell. */
  bell: BellV1 | false;
  ended: boolean;
  panes: number;
  // Only tabs in the same section can swap places: one folder of a project,
  // or no project.
  section: string | undefined;
};

/** What a bell means. */
export const bellWords: Record<BellV1, string> = {
  asks: "Waits for your answer",
  failed: "Stopped with an error",
  rang: "Needs attention",
};

/** The reasons of a bell, the most urgent first. */
export const urgency = ["asks", "failed", "rang"] as const;

/** The sign of a tab that needs attention: a full bell when a program waits
 * for an answer, a warning when it stopped with an error, and the outline of a
 * bell when it only rang. */
export function TabBell({ why }: { why: BellV1 }) {
  return (
    <svg
      className="tab-bell"
      data-why={why}
      aria-hidden="true"
      viewBox="0 0 16 16"
    >
      {why === "failed" ? (
        <path
          fillRule="evenodd"
          d="M6.6 2.2a1.6 1.6 0 0 1 2.8 0l5.4 9.9a1.6 1.6 0 0 1-1.4 2.4H2.6a1.6 1.6 0 0 1-1.4-2.4ZM7.1 5.5v4.4h1.8V5.5ZM7.1 11v1.8h1.8V11Z"
        />
      ) : (
        <path d="M8 2a4 4 0 0 0-4 4v2.5L2.8 11h10.4L12 8.5V6a4 4 0 0 0-4-4ZM6.5 13a1.5 1.5 0 0 0 3 0" />
      )}
    </svg>
  );
}

/** A name in the strip or in the sidebar, and in quiet text the place that
 * tells it from another of the same name. In a narrow row the name keeps its
 * first letters and the place its last ones: folders of one kind, such as the
 * worktrees of a repository, differ at the end. */
export function TabName({ name, place }: { name: string; place?: string }) {
  return (
    <>
      <span
        className="tab-label"
        style={place ? { minWidth: Math.min(name.length, 6) + "ch" } : {}}
      >
        {name}
      </span>
      {place && (
        <small className="tab-place" dir="rtl">
          <bdi dir="ltr">· {place}</bdi>
        </small>
      )}
    </>
  );
}

/** The same in one text, for a menu and a screen reader. */
export const fullName = (name: string, place?: string) =>
  place ? name + " · " + place : name;

/** What a tab shows to a pointer that rests on it: its whole name, what its
 * shell reports, what its signs say, and the folder of its project. */
export const tabHint = ({ path, ...tab }: Tab) =>
  [...new Set([tab.label, tab.detail, tabDescription(tab), path])]
    .filter(Boolean)
    .join("\n");

/** What the signs of a tab say, for a screen reader and for its tooltip. */
export const tabDescription = (tab: Tab) =>
  [
    tab.bell
      ? bellWords[tab.bell]
      : tab.done
        ? "Done"
        : tab.working && "Working",
    tab.ended && "Session ended",
    tab.panes > 1 && tab.panes + " panes",
    tab.path,
  ]
    .filter(Boolean)
    .join(", ") || undefined;

/** The sign of a tab: a bell when it needs attention, a dot when it is done,
 * or a half-filled circle that turns while work goes on. The dot is the same
 * circle, so the circle can close when the work ends. */
export function TabSign({
  bell,
  done,
  working,
}: Pick<Tab, "bell" | "done" | "working">) {
  const circle = useRef<SVGSVGElement>(null);
  const turns = working && !done && !bell;
  // All circles turn on one beat, whenever their work started.
  useLayoutEffect(() => {
    if (turns)
      for (const animation of circle.current!.getAnimations())
        if (animation instanceof CSSAnimation) animation.startTime = 0;
  }, [turns]);
  if (bell) return <TabBell why={bell} />;
  return (
    (done || working) && (
      <svg
        ref={circle}
        className={"tab-circle " + (done ? "tab-done" : "tab-working")}
        aria-hidden="true"
        viewBox="0 0 16 16"
      >
        <circle cx="8" cy="8" r="5.5" />
        {/* Two halves, one over the other until the work is done. Each goes
            a little past the middle, so that no line shows between them. */}
        <path d="M8.3 2.5H8a5.5 5.5 0 0 0 0 11h.3Z" />
        <path d="M8.3 2.5H8a5.5 5.5 0 0 0 0 11h.3Z" />
      </svg>
    )
  );
}

/** How many panes a tab has, when it has more than one. The picture of a split
 * says what the number counts. */
export function TabPanes({ panes }: Pick<Tab, "panes">) {
  return (
    panes > 1 && (
      <span className="tab-panes" aria-hidden="true">
        <svg viewBox="0 0 16 16">
          <path d="M3.5 3h9A1.5 1.5 0 0 1 14 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7A1.5 1.5 0 0 1 3.5 3ZM8 3v10" />
        </svg>
        {panes}
      </span>
    )
  );
}

type Drag = {
  id: number;
  index: number;
  start: number;
  width: number;
  /** The room that each tab of the strip takes, with the gap after it. */
  widths: number[];
};

/**
 * How many tabs a dragged tab has passed after it moved by x. It passes a
 * tab at the middle of that tab. The tabs are not all one width: the tab in
 * view is wider in a full strip.
 */
export function slotsPassed(widths: number[], index: number, x: number) {
  const side = Math.sign(x);
  let left = Math.abs(x);
  let steps = 0;
  for (
    let at = index + side;
    side && widths[at] !== undefined && left >= widths[at] / 2;
    at += side
  ) {
    left -= widths[at];
    steps += side;
  }
  return steps;
}

// How far a tab may move: it stays among the tabs of its own section.
export function dragSteps(tabs: Tab[], index: number, wanted: number) {
  let low = index;
  let high = index;
  while (low > 0 && tabs[low - 1].section === tabs[index].section) low--;
  while (
    high < tabs.length - 1 &&
    tabs[high + 1].section === tabs[index].section
  )
    high++;
  return Math.max(low - index, Math.min(high - index, wanted));
}

export function TabStrip({
  tabs,
  disabled,
  newHint,
  select,
  create,
  close,
  move,
  menu,
  rename,
  leave,
  doubleClickCreates = true,
}: {
  tabs: Tab[];
  disabled: boolean;
  newHint: string;
  select: (id: number) => void;
  create: () => void;
  close?: (id: number) => void;
  move?: (id: number, steps: number) => void;
  /** Opens the menu of a tab at a point of the window. */
  menu?: (id: number, x: number, y: number) => void;
  /** Asks for the name of a tab. */
  rename?: (id: number) => void;
  /** Gives the keyboard back to the terminal. */
  leave: () => void;
  // Off under an overlay title bar, where a double-click zooms the window.
  doubleClickCreates?: boolean;
}) {
  const current = useRef<HTMLDivElement>(null);
  const place = tabs.findIndex((tab) => tab.current);
  const currentId = tabs[place]?.id;
  // A tab that shows its place is wider, and moves the ones after it.
  const wide = tabs.filter((tab) => tab.place).length;
  // The tab in view stays in sight, also when the keyboard moves it.
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentId, place, tabs.length, wide]);

  // The strip scrolls when it is full. Its edge fades where tabs are out
  // of view on that side.
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = list.current;
    if (!strip) return;
    const mark = () => {
      const start = strip.scrollLeft > 1;
      const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      if (start || end)
        strip.dataset.more = start && end ? "both" : start ? "start" : "end";
      else delete strip.dataset.more;
    };
    mark();
    strip.addEventListener("scroll", mark, { passive: true });
    let width = strip.clientWidth;
    const sized = new ResizeObserver(() => {
      // The tab in view stays in sight when the window gets smaller.
      if (width !== strip.clientWidth)
        current.current?.scrollIntoView({
          block: "nearest",
          inline: "nearest",
        });
      width = strip.clientWidth;
      mark();
    });
    sized.observe(strip);
    return () => {
      strip.removeEventListener("scroll", mark);
      sized.disconnect();
    };
  }, [currentId, place, tabs.length, wide]);

  // The tab that the first click of a double-click chose. That click can
  // bring the tab into view, so the second one can land on the close button
  // or on the next tab. Both clicks are for this tab.
  const chosen = useRef<number>(undefined);
  const drag = useRef<Drag>(undefined);
  const dragged = useRef(false);
  // The press slid far enough to lift the tab, wherever it came down.
  const slid = useRef(false);
  // The last click on a tab ended such a press.
  const ended = useRef(false);
  const [offset, setOffset] = useState<{ id: number; x: number }>();
  // The tab in the hand. It can go while it is held: its shell can exit.
  const held =
    drag.current && tabs[drag.current.index]?.id === drag.current.id
      ? drag.current
      : undefined;
  const lifted = held ? offset : undefined;
  const steps = (x: number) =>
    held
      ? dragSteps(tabs, held.index, slotsPassed(held.widths, held.index, x))
      : 0;
  const shift = lifted ? steps(lifted.x) : 0;
  const from = held?.index ?? 0;
  const drop = () => {
    drag.current = undefined;
    setOffset(undefined);
  };

  return (
    <div
      className="tab-strip"
      onClickCapture={(event) => {
        // A first click starts anew. The tab that takes it says so.
        if (event.detail <= 1) chosen.current = undefined;
      }}
      onDoubleClick={(event) => {
        // The empty part of the strip opens a tab, as in a browser.
        if (
          doubleClickCreates &&
          event.target === event.currentTarget &&
          !disabled
        )
          create();
      }}
    >
      <div
        ref={list}
        role="tablist"
        aria-label="Terminal tabs"
        onKeyDown={(event) =>
          listKeys(event, "[role=tab]", ["ArrowLeft", "ArrowRight"], leave)
        }
      >
        {tabs.map((tab, index) => {
          const moving = lifted?.id === tab.id;
          // Tabs between the old and the new place make room.
          const displaced =
            lifted && !moving
              ? shift > 0 && index > from && index <= from + shift
                ? -1
                : shift < 0 && index < from && index >= from + shift
                  ? 1
                  : 0
              : 0;
          return (
            <div
              key={tab.id}
              ref={tab.current ? current : null}
              className="tab"
              data-current={tab.current || undefined}
              data-ended={tab.ended || undefined}
              data-moving={moving || undefined}
              style={
                moving
                  ? { transform: `translateX(${lifted.x}px)` }
                  : displaced
                    ? {
                        transform: `translateX(${displaced * held!.width}px)`,
                      }
                    : undefined
              }
            >
              <button
                role="tab"
                aria-selected={tab.current}
                tabIndex={tab.current ? 0 : -1}
                title={tabHint(tab)}
                aria-description={tabDescription(tab)}
                disabled={disabled}
                onClick={(event) => {
                  ended.current = slid.current;
                  // A drag swallows the click of its own release. A click
                  // from the keyboard is never that one.
                  const release = dragged.current && event.detail > 0;
                  dragged.current = false;
                  if (release) return;
                  if (event.detail > 1 && chosen.current !== undefined) {
                    // The end of a double-click that began on another tab.
                    if (chosen.current !== tab.id) return;
                  } else chosen.current = tab.id;
                  select(tab.id);
                }}
                onMouseDown={keepMiddlePress}
                onAuxClick={(event) => {
                  if (event.button === 1 && close) close(tab.id);
                }}
                onDoubleClick={() => {
                  // The second click can be the end of a drag.
                  if (!ended.current) rename?.(chosen.current ?? tab.id);
                }}
                onContextMenu={(event) => {
                  if (!menu || event.shiftKey) return;
                  event.preventDefault();
                  menu(tab.id, event.clientX, event.clientY);
                }}
                onKeyDown={(event) => {
                  // The menu key, and Shift+F10 where a keyboard has none.
                  if (
                    menu &&
                    (event.key === "ContextMenu" ||
                      (event.key === "F10" && event.shiftKey))
                  ) {
                    event.preventDefault();
                    const box = event.currentTarget.getBoundingClientRect();
                    menu(tab.id, box.left, box.bottom);
                  }
                }}
                onPointerDown={(event) => {
                  // A drag swallows only the click that ends it. That click
                  // does not come when the move turns the tabs off first.
                  dragged.current = false;
                  slid.current = false;
                  if (event.button !== 0 || !move || disabled) return;
                  // The pointer can leave the tab before its first move
                  // and come up anywhere. The tab hears both.
                  event.currentTarget.setPointerCapture(event.pointerId);
                  // The strip lays tabs out with a 4px gap.
                  const widths = Array.from(
                    event.currentTarget.parentElement!.parentElement!.children,
                    (tab) => tab.getBoundingClientRect().width + 4,
                  );
                  drag.current = {
                    id: tab.id,
                    index,
                    start: event.clientX,
                    width: widths[index],
                    widths,
                  };
                }}
                onPointerMove={(event) => {
                  const active = drag.current;
                  if (!active || active.id !== tab.id) return;
                  // No button is down: the release was lost.
                  if (!(event.buttons & 1)) return drop();
                  const x = event.clientX - active.start;
                  if (!offset && Math.abs(x) < 6) return;
                  setOffset({ id: tab.id, x });
                }}
                onPointerUp={() => {
                  // A tab that comes down in its own place was clicked
                  // with a hand that slid.
                  const by = lifted ? steps(lifted.x) : 0;
                  slid.current = !!lifted;
                  if (by) {
                    dragged.current = true;
                    move!(tab.id, by);
                  }
                  drop();
                }}
                onPointerCancel={drop}
                onLostPointerCapture={drop}
              >
                <TabSign {...tab} />
                <TabName name={tab.label} place={tab.place} />
                <TabPanes {...tab} />
              </button>
              {close && (
                <button
                  className="tab-close"
                  aria-label={"Close " + fullName(tab.label, tab.place)}
                  title="Close tab"
                  tabIndex={-1}
                  disabled={disabled}
                  onClick={(event) => {
                    // The end of a double-click that began on a tab asks
                    // for that tab's name. It does not close a tab.
                    if (event.detail > 1 && chosen.current !== undefined)
                      rename?.(chosen.current);
                    else close(tab.id);
                  }}
                >
                  <svg aria-hidden="true" viewBox="0 0 16 16">
                    <path d="m4.5 4.5 7 7m0-7-7 7" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        className="tab-new"
        aria-label="New tab"
        title={`New tab (${newHint})`}
        disabled={disabled}
        onClick={create}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="M8 3v10M3 8h10" />
        </svg>
      </button>
    </div>
  );
}
