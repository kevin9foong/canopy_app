import { expect, test } from "vitest";
import {
  fitScale,
  margin,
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

test("fit fills the stage on one axis but for a margin, up to twice", () => {
  const stage = { width: 1000 + 2 * margin, height: 500 + 2 * margin };
  expect(fitScale(stage, { width: 4000, height: 1000 })).toBe(0.25);
  expect(fitScale(stage, { width: 100, height: 1000 })).toBe(0.5);
  expect(fitScale(stage, { width: 10, height: 10 })).toBe(2);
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
