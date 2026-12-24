import { expect, test } from "vitest";
import { decode } from "./markdown";

test("character references read as characters", () => {
  expect(decode("AT&amp;T &lt;b&gt; &quot;x&quot; &#169; &#x1F680;")).toBe(
    'AT&T <b> "x" © 🚀',
  );
});

test("unknown or impossible references stay as written", () => {
  expect(decode("&bogus; &#0; &#x110000; a & b")).toBe(
    "&bogus; &#0; &#x110000; a & b",
  );
});
