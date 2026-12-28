import { expect, test } from "vitest";
import type { ActivityV1, AttemptV1 } from "./progress-api";
import { restart } from "./restart";

/** A task whose first run goes on with revision 1. Revision 2 is saved. */
function runtime() {
  const history = [
    { id: 1, revision: 1, status: "running", finished: "" },
  ] as AttemptV1[];
  const asked: string[] = [];
  let status = "running";
  const world = {
    asked,
    history,
    /** Requests to run that get lost while the old run still ends. */
    lost: 0,
    end(how: string) {
      status = history[0].status = how;
      if (how !== "review") history[0].finished = "9";
    },
    begin(revision: number) {
      const id = history[0].id + 1;
      status = "running";
      history.unshift({ ...history[0], id, revision, status, finished: "" });
    },
    stops: () => world.end("cancelled"),
    starts: () => world.begin(2),
    progress: async () => ({
      activity: [{ id: 7, status }] as ActivityV1[],
      history: [...history],
    }),
    queue: async (action: { kind: string }) => {
      asked.push(action.kind);
      if (action.kind === "stop") world.stops();
      else if (world.lost-- <= 0) world.starts();
      return null;
    },
    wait(): void {
      status = "queued";
    },
    go: (wanted = () => true) =>
      restart({ id: 7, attempt: 1, revision: 2, run: [7] }, world, wanted, 0),
  };
  return world;
}

test("a run stops once, and the task runs once with the change", async () => {
  const world = runtime();
  await world.go();
  expect(world.asked).toEqual(["stop", "run"]);
});

test("nothing runs before a slow stop is done", async () => {
  const world = runtime();
  world.stops = () => void setTimeout(() => world.end("cancelled"), 30);
  const done = world.go();
  await new Promise((later) => setTimeout(later, 15));
  expect(world.asked).toEqual(["stop"]);
  await done;
  expect(world.asked).toEqual(["stop", "run"]);
});

test("a run that ended by itself needs no stop", async () => {
  const world = runtime();
  world.end("done");
  await world.go();
  expect(world.asked).toEqual(["run"]);
});

test("a run that started with the change goes on", async () => {
  const world = runtime();
  world.end("failed");
  world.begin(2);
  await world.go();
  expect(world.asked).toEqual([]);
});

test("a run that started before the change stops as well", async () => {
  const world = runtime();
  world.end("failed");
  world.begin(1);
  await world.go();
  expect(world.asked).toEqual(["stop", "run"]);
  expect(world.history[0]).toMatchObject({ id: 3, revision: 2 });
});

test("a request that was lost is asked again, and one in the queue is not", async () => {
  const world = runtime();
  world.lost = 1;
  world.starts = world.wait;
  await world.go();
  expect(world.asked).toEqual(["stop", "run", "run"]);
});

test("a stop that fails says so, and nothing runs", async () => {
  const world = runtime();
  world.stops = () => {
    throw Error("No connection");
  };
  await expect(world.go()).rejects.toThrow("No connection");
  expect(world.asked).toEqual(["stop"]);
});

test("a person looks at a run that nobody saw the end of", async () => {
  const world = runtime();
  world.stops = () => world.end("review");
  await world.go();
  expect(world.asked).toEqual(["stop"]);
});

test("a person who stops the task for good gets no new run", async () => {
  const world = runtime();
  let wanted = true;
  world.stops = () => {
    wanted = false;
    world.end("cancelled");
  };
  await world.go(() => wanted);
  expect(world.asked).toEqual(["stop"]);
});
