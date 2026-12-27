import { expect, test } from "vitest";
import {
  enlargedFrom,
  fitScale,
  placeAt,
  scrollFor,
  zoomRange,
  zoomScale,
} from "./picture-viewer";

const image = (
  attribute: number | undefined,
  natural: [number, number],
  shown: [number, number],
) =>
  enlargedFrom(
    {
      src: "blob:x",
      getAttribute: () => (attribute ? String(attribute) : null),
      closest: () => null,
      naturalWidth: natural[0],
      naturalHeight: natural[1],
      width: shown[0],
      height: shown[1],
    },
    "x",
  );

test("a picture takes its stated width, else its own, else the shown one", () => {
  expect(image(600, [300, 150], [100, 50])).toMatchObject({
    width: 600,
    height: 300,
  });
  expect(image(undefined, [300, 150], [100, 50])).toMatchObject({
    width: 300,
    height: 150,
  });
  expect(image(undefined, [0, 0], [800, 200])).toMatchObject({
    width: 800,
    height: 200,
  });
});

test("fit fills the stage on one axis, up to four times", () => {
  const stage = { width: 1000, height: 500 };
  expect(fitScale(stage, { width: 4000, height: 1000 })).toBe(0.25);
  expect(fitScale(stage, { width: 100, height: 1000 })).toBe(0.5);
  expect(fitScale(stage, { width: 10, height: 10 })).toBe(4);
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
