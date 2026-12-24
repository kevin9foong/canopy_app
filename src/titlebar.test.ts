import { afterEach, expect, test, vi } from "vitest";
import { titlebarHeight, watchTitlebar } from "./titlebar";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  let listener: ((event: MouseEvent) => void) | undefined;
  vi.stubGlobal("document", {
    addEventListener: (_: string, fn: (event: MouseEvent) => void) => {
      listener = fn;
    },
    removeEventListener: () => {
      listener = undefined;
    },
  });
  const drag = vi.fn();
  const zoom = vi.fn();
  const stop = watchTitlebar(drag, zoom);
  const press = (init: {
    y: number;
    control?: boolean;
    button?: number;
    detail?: number;
  }) => {
    const event = {
      button: init.button ?? 0,
      clientY: init.y,
      detail: init.detail ?? 1,
      target: { closest: () => (init.control ? {} : null) },
      preventDefault: vi.fn(),
    };
    listener?.(event as unknown as MouseEvent);
    return event;
  };
  return { drag, zoom, stop, press };
}

test("the empty title strip drags and zooms the window", () => {
  const { drag, zoom, press } = setup();
  expect(press({ y: 10 }).preventDefault).toHaveBeenCalled();
  expect(drag).toHaveBeenCalledTimes(1);
  press({ y: titlebarHeight, detail: 2 });
  expect(zoom).toHaveBeenCalledTimes(1);
  expect(drag).toHaveBeenCalledTimes(1);
});

test("controls, other buttons and the page below keep their clicks", () => {
  const { drag, zoom, stop, press } = setup();
  expect(press({ y: 10, control: true }).preventDefault).not.toHaveBeenCalled();
  press({ y: 10, button: 2 });
  press({ y: titlebarHeight + 1 });
  stop();
  press({ y: 10 });
  expect(drag).not.toHaveBeenCalled();
  expect(zoom).not.toHaveBeenCalled();
});
