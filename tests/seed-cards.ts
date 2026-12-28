// One setup deadline across all batches, independent of interaction targets.
// A stalled webview cannot run its own watchdog. Let the benchmark's finally
// tear down the disposable process if an in-flight batch never returns.
export async function seedCards(
  count: number,
  saveBatch: (first: number, last: number) => unknown,
  now = () => performance.now(),
) {
  const started = now();
  const limit = 180_000;
  let completed = 0;
  const timeout = () =>
    Error(
      `Board seed timeout after ${Math.round(now() - started)}ms, ${completed}/${count} cards confirmed`,
    );
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout()), limit);
  });
  try {
    while (completed < count) {
      const last = Math.min(completed + 50, count);
      await Promise.race([saveBatch(completed + 1, last), deadline]);
      completed = last;
      const elapsed = now() - started;
      if (elapsed >= limit) throw timeout();
      console.log(
        `Board seed ${completed}/${count} in ${Math.round(elapsed)}ms`,
      );
    }
  } finally {
    clearTimeout(timer);
  }
}
