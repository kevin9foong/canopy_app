import { expect, test } from "vitest";
import {
  drawnWidth,
  fitScale,
  margin,
  openScale,
  ownSize,
  placeAt,
  scrollFor,
  zoomRange,
  zoomScale,
} from "./picture-viewer";

test("a picture takes its stated width, else its own", () => {
  const natural = { naturalWidth: 300, naturalHeight: 150 };
  expect(ownSize(natural, 600)).toEqual({ width: 600, height: 300 });
  expect(ownSize(natural)).toEqual({ width: 300, height: 150 });
  // An engine can give no size for a vector image that states none.
  expect(ownSize({ naturalWidth: 0, naturalHeight: 0 }, 800)).toEqual({
    width: 800,
    height: 400,
  });
});

test("a vector image that states no width gets one", () => {
  const svg = (attributes: string) =>
    `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" ${attributes}><rect width="9"/></svg>`;
  expect(drawnWidth(svg('width="40" height="20"'))).toBeUndefined();
  expect(drawnWidth(svg("width='4.5cm' viewBox='0 0 9 9'"))).toBeUndefined();
  // A percentage is a part of a room that the image does not have.
  expect(drawnWidth(svg('width="100%" viewBox="0 0 1067.5 640"'))).toBe(1067.5);
  expect(drawnWidth(svg('viewBox="-8,-8,520,90" stroke-width="2"'))).toBe(520);
  // An icon has a drawing of a few units.
  expect(drawnWidth(svg('viewBox="0 0 24 24"'))).toBe(300);
  expect(drawnWidth(svg(""))).toBe(800);
});

test("fit fills the stage on one axis but for a margin, up to twice", () => {
  const stage = { width: 1000 + 2 * margin, height: 500 + 2 * margin };
  expect(fitScale(stage, { width: 4000, height: 1000 })).toBe(0.25);
  expect(fitScale(stage, { width: 100, height: 1000 })).toBe(0.5);
  expect(fitScale(stage, { width: 10, height: 10 })).toBe(2);
});

test("a pressed picture opens larger than it was", () => {
  // The window shows all of it, larger.
  expect(openScale(0.5, 0)).toBe("fit");
  expect(openScale(0.5, 0.4)).toBe("fit");
  // It does not, so a part of it is in view: twice as large, up to 100%.
  expect(openScale(0.5, 0.42)).toBe(0.84);
  expect(openScale(0.2, 0.7)).toBe(1);
  // It was that large already.
  expect(openScale(1, 1.2)).toBe(1.5);
});

test("a diagram that would be too small to read opens at its actual size", () => {
  expect(openScale(0.27, 0, true)).toBe(1);
  expect(openScale(0.27, 0.17, true)).toBe(1);
  expect(openScale(0.5, 1.2, true)).toBe(1.5);
  // Its words can be read with all of it in view.
  expect(openScale(0.6, 0, true)).toBe("fit");
  // Not one step larger with its end cut off.
  expect(openScale(0.95, 0.91, true)).toBe("fit");
  // Words that are small there get larger.
  expect(openScale(0.72, 0.7, true)).toBe(1);
  // Enlarge makes nothing smaller.
  expect(openScale(0.8, 1, true)).toBe(1.25);
  // An image has no words that must be read.
  expect(openScale(0.27, 0)).toBe("fit");
});

test("a fixed zoom stays between the least and the most", () => {
  expect(zoomRange(2)).toEqual({ min: 0.25, max: 8 });
  expect(zoomRange(0.1)).toEqual({ min: 0.1, max: 8 });
  expect(zoomScale("fit", 0.1)).toBe(0.1);
  expect(zoomScale(20, 2)).toBe(8);
  expect(zoomScale(0.01, 2)).toBe(0.25);
});

test("the place under the pointer stays there as the scale changes", () => {
  // Larger than the stage before and after.
  const place = placeAt(300, 120, 1000, 800, 2);
  expect(place).toBe(210);
  const scroll = scrollFor(place, 300, 1000, 800, 3);
  expect(placeAt(300, scroll, 1000, 800, 3)).toBe(place);
  // Smaller than the stage before, in its middle, and larger after.
  const middle = placeAt(400, 0, 1000, 400, 1);
  expect(middle).toBe(100);
  expect(scrollFor(middle, 400, 1000, 400, 5)).toBe(100);
});
