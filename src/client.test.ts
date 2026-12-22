import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SessionManager } from "./client";

const { invoke, Channel } = vi.hoisted(() => ({
  invoke: vi.fn(),
  Channel: class {
    constructor(public onmessage: (value: boolean) => void) {}
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel }));

let sessions: SessionManager;

beforeEach(async () => {
  // Each test starts with a fresh cache of per-session clients.
  vi.resetModules();
  sessions = (await import("./client")).sessions;
  vi.mocked(invoke).mockReset().mockResolvedValue(undefined);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function startWait(id = 1, after = 7) {
  const settled = vi.fn();
  void sessions.client(id).waitOutput!(after).then(settled);
  expect(invoke).toHaveBeenLastCalledWith("wait_output", {
    id,
    after,
    wake: expect.any(Channel),
  });
  const { wake } = vi.mocked(invoke).mock.lastCall![1] as {
    wake: InstanceType<typeof Channel>;
  };
  return { wake, settled };
}

test("a fast wake reaches the reader before the command acknowledges", async () => {
  let acknowledge!: () => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise<void>((resolve) => (acknowledge = resolve)),
  );
  const { wake, settled } = startWait();
  wake.onmessage(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toHaveBeenCalledWith(true);
  acknowledge();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("a rejected wait command returns to polling immediately", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("unavailable"));
  const { settled } = startWait();
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toHaveBeenCalledWith(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("a duplicate wait can decline without cancelling the original", async () => {
  const original = startWait();
  const duplicate = startWait();
  duplicate.wake.onmessage(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(duplicate.settled).toHaveBeenCalledWith(false);
  expect(original.settled).not.toHaveBeenCalled();
  original.wake.onmessage(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(original.settled).toHaveBeenCalledWith(true);
  expect(vi.getTimerCount()).toBe(0);
});

test("acknowledgement leaves the reader waiting for the channel", async () => {
  const { wake, settled } = startWait();
  await vi.advanceTimersByTimeAsync(200);
  expect(settled).not.toHaveBeenCalled();
  wake.onmessage(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toHaveBeenCalledWith(true);
  expect(vi.getTimerCount()).toBe(0);
});

test("a lost wake disables waits only for that session after 500 ms", async () => {
  const { wake, settled } = startWait();
  await vi.advanceTimersByTimeAsync(499);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith(false);
  wake.onmessage(true);
  const retry = vi.fn();
  void sessions.client(1).waitOutput!(8).then(retry);
  await vi.advanceTimersByTimeAsync(0);
  expect(retry).toHaveBeenCalledWith(false);
  expect(invoke).toHaveBeenCalledTimes(1);

  const other = startWait(2, 8);
  other.wake.onmessage(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(other.settled).toHaveBeenCalledWith(true);
});
