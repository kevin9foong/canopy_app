import { expect, test } from "vitest";
import {
  age,
  left,
  level,
  resets,
  summary,
  tightest,
  windowName,
} from "./limits";

const now = 1_800_000_000;
const fiveHour = {
  minutes: 300,
  used: 76.4,
  resetsAt: now + 2 * 3600 + 14 * 60,
};
const weekly = {
  minutes: 10080,
  used: 41,
  resetsAt: now + 3 * 86400 + 4 * 3600,
};

test("what is left counts down from the whole window", () => {
  expect(left(fiveHour, now)).toBe(24);
  expect(left({ minutes: 300, used: 0 }, now)).toBe(100);
  expect(left({ minutes: 300, used: 140 }, now)).toBe(0);
  // The agent last reported before the window started again.
  expect(left({ ...fiveHour, resetsAt: now - 1 }, now)).toBe(100);
  expect(resets({ ...fiveHour, resetsAt: now - 1 }, now)).toBe("has reset");
});

test("the tightest window speaks for the agent", () => {
  const agent = { agent: "claude", updated: now, limits: [weekly, fiveHour] };
  expect(tightest(agent, now)).toBe(fiveHour);
  expect(summary([agent], now)).toBe("Claude 24% left (5-hour)");
  expect(
    summary(
      [
        { agent: "codex", updated: now, limits: [{ minutes: 10080, used: 9 }] },
        agent,
      ],
      now,
    ),
  ).toBe("Codex 91% left (weekly), Claude 24% left (5-hour)");
  expect(summary([], now)).toBe("Agent usage");
});

test("the limit of one model does not speak for the agent", () => {
  const model = { ...weekly, model: "Fable", used: 97 };
  const agent = {
    agent: "claude",
    updated: now,
    limits: [fiveHour, weekly, model],
  };
  expect(tightest(agent, now)).toBe(fiveHour);
  expect(summary([agent], now)).toBe(
    "Claude 24% left (5-hour), Fable 3% left (weekly)",
  );
  // The agent gave a period that Canopy does not know.
  const { minutes: _, ...unknown } = model;
  expect(summary([{ ...agent, limits: [weekly, unknown] }], now)).toBe(
    "Claude 59% left (weekly), Fable 3% left",
  );
});

test("levels warn before a window runs out", () => {
  expect([100, 26, 25, 11, 10, 0].map(level)).toEqual([
    "ok",
    "ok",
    "warn",
    "warn",
    "low",
    "low",
  ]);
});

test("windows and times read in the largest two units", () => {
  expect([300, 10080, 1440, 43200, 90].map(windowName)).toEqual([
    "5-hour",
    "Weekly",
    "Daily",
    "30-day",
    "90-minute",
  ]);
  expect(resets(fiveHour, now)).toBe("resets in 2h 14m");
  expect(resets(weekly, now)).toBe("resets in 3d 4h");
  expect(resets({ minutes: 300, used: 1, resetsAt: now + 20 }, now)).toBe(
    "resets in 1m",
  );
  expect(resets({ minutes: 300, used: 1, resetsAt: now + 7200 }, now)).toBe(
    "resets in 2h",
  );
  expect(resets({ minutes: 300, used: 1 }, now)).toBe("");
  expect(age(now - 30, now)).toBe("now");
  expect(age(now - 12 * 60, now)).toBe("12m ago");
  expect(age(now - 2 * 86400, now)).toBe("2d ago");
});
