import type { Client } from "./client";

// Keep accepted bytes ordered across renderer replacement, even when the
// user switches away and back before a bracketed paste finishes.
const queues = new WeakMap<Client, Promise<void>>();

const listeners = new WeakMap<Client, () => void>();
export function watchInput(client: Client, wake: () => void) {
  listeners.set(client, wake);
  return () => {
    if (listeners.get(client) === wake) listeners.delete(client);
  };
}
export function hasPendingInput(client: Client) {
  return queues.has(client);
}

export function sendInput(client: Client, pending: string | Promise<string>) {
  const previous = queues.get(client) ?? Promise.resolve();
  const result = previous.then(async () => {
    const data = await pending;
    for (let i = 0; i < data.length;) {
      let end = Math.min(i + 8192, data.length);
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
      await client({ kind: "input", data: data.slice(i, end) });
      listeners.get(client)?.();
      i = end;
    }
  });
  queues.set(client, result);
  const release = () => {
    if (queues.get(client) === result) queues.delete(client);
  };
  void result.then(release, release);
  return result;
}
