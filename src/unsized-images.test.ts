import { expect, it } from "vitest";
import { sized } from "./unsized-images";

it("adds the size of the file to an inline image without one", () => {
  // Four characters hold three bytes. Padding and line ends hold none.
  expect(sized("File=inline=1:QUJD")).toBe("File=inline=1;size=3:QUJD");
  expect(sized("File=inline=1;width=4:QUI=")).toBe(
    "File=inline=1;width=4;size=2:QUI",
  );
  expect(sized("File=inline=1:QQ==")).toBe("File=inline=1;size=1:QQ");
  expect(sized("File=inline=1:QUJD\nREVG\n")).toBe(
    "File=inline=1;size=6:QUJDREVG",
  );
});

it("leaves the other sequences to the add-on", () => {
  expect(sized("File=inline=1;size=3:QUJD")).toBeUndefined();
  expect(sized("File=size=3;inline=1:QUJD")).toBeUndefined();
  // A name that ends in "size" is not a size.
  expect(sized("File=name=cGFnZXNpemU;inline=1:QUJD")).toBe(
    "File=name=cGFnZXNpemU;inline=1;size=3:QUJD",
  );
  expect(sized("File=inline=1:")).toBeUndefined();
  expect(sized("File=inline=1")).toBeUndefined();
  expect(sized("SetMark")).toBeUndefined();
  expect(sized("CurrentDir=/tmp")).toBeUndefined();
});
