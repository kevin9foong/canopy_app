import { expect, test } from "vitest";
import { tabLabel, tellApart, withoutSpinner } from "./tab-title";

test("an idle shell title shows its folder name", () => {
  expect(tabLabel({ title: "me@host:~/code/app" }, "Terminal 1")).toEqual({
    label: "app",
    detail: "~/code/app",
  });
  expect(tabLabel({ title: "me@host: ~" }, "Terminal 1").label).toBe("~");
  expect(tabLabel({ title: "/" }, "Terminal 1").label).toBe("/");
  expect(tabLabel({ title: "/srv/www/" }, "Terminal 1").label).toBe("www");
});

test("a running command is shown as reported", () => {
  expect(
    tabLabel({ title: "vim notes.md", cwd: "/Users/me/app" }, "Terminal 1"),
  ).toEqual({ label: "vim notes.md", detail: "/Users/me/app" });
  // An address in a command is not a user and host prefix.
  expect(tabLabel({ title: "ssh me@host" }, "Terminal 1").label).toBe(
    "ssh me@host",
  );
});

test("the spinner of an agent is not part of its title", () => {
  // As Codex 0.180.0 sends them.
  expect(withoutSpinner("⠹ Write a tree story | app")).toBe(
    "Write a tree story | app",
  );
  expect(withoutSpinner("⠹")).toBe("⠹");
  expect(withoutSpinner("Write ⠹ here")).toBe("Write ⠹ here");
});

test("a Windows shell path shows the program name", () => {
  expect(
    tabLabel({ title: "C:\\WINDOWS\\system32\\cmd.exe" }, "Terminal 1"),
  ).toEqual({ label: "cmd.exe", detail: "C:\\WINDOWS\\system32\\cmd.exe" });
  expect(
    tabLabel(
      { title: "Administrator: C:\\Program Files\\PowerShell\\7\\pwsh.exe" },
      "Terminal 1",
    ).label,
  ).toBe("pwsh.exe");
});

test("the folder or the terminal number stands in for a missing title", () => {
  expect(tabLabel({ cwd: "/Users/me/my repo" }, "Terminal 2")).toEqual({
    label: "my repo",
    detail: "/Users/me/my repo",
  });
  expect(tabLabel({ title: "  " }, "Terminal 2")).toEqual({
    label: "Terminal 2",
  });
  expect(tabLabel(undefined, "Terminal 3")).toEqual({ label: "Terminal 3" });
});

test("a name that a person gave comes before every report", () => {
  expect(
    tabLabel({ title: "vim notes.md", cwd: "~/code" }, "Terminal 2", "review"),
  ).toEqual({ label: "review", detail: "vim notes.md" });
  expect(tabLabel(undefined, "Terminal 2", "review")).toEqual({
    label: "review",
    detail: "Terminal 2",
  });
  // No name, or an empty one, leaves the report as it is.
  expect(tabLabel({ cwd: "/srv/app" }, "Terminal 2", "").label).toBe("app");
});

test("tabs of one name show the part of their folders that differs", () => {
  const places = (...tabs: [string, string?][]) =>
    tellApart(tabs.map(([label, folder]) => ({ label, folder })));
  expect(
    places(["claude", "/code/atlas"], ["claude", "/code/beacon/"], ["vim"]),
  ).toEqual(["atlas", "beacon", undefined]);
  // Two folders of one name: the folder around them differs.
  expect(
    places(["claude", "/a/api"], ["claude", "C:\\b\\api"], ["vim", "/b/api"]),
  ).toEqual(["a", "b", undefined]);
  // A folder that holds the other one has nothing of its own to show.
  expect(places(["claude", "/api"], ["claude", "/code/api"])).toEqual([
    "/api",
    "code",
  ]);
});

test("tabs of one name in one folder, or in none, show their name alone", () => {
  expect(
    tellApart([
      { label: "claude", folder: "/code/atlas" },
      { label: "claude", folder: "/code/atlas" },
      { label: "claude" },
    ]),
  ).toEqual([undefined, undefined, undefined]);
});
