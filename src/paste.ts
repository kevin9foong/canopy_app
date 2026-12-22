type Read = {
  resolve(text: string): void;
  reject(error: unknown): void;
};

// A clipboard promise can stay pending indefinitely. Its handlers keep
// only this slot, which cancellation disconnects from the input queue.
function forward(source: Promise<string>, slot: { current?: Read }) {
  void source.then(
    (text) => slot.current?.resolve(text),
    (error) => slot.current?.reject(error),
  );
}

export function pasteReads() {
  const pending = new Set<() => void>();
  return {
    read(load: () => Promise<string>) {
      return new Promise<string>((resolve, reject) => {
        const slot: { current?: Read } = {};
        const cancel = () => {
          delete slot.current;
          resolve("");
        };
        pending.add(cancel);
        slot.current = {
          resolve(text) {
            pending.delete(cancel);
            resolve(text);
          },
          reject(error) {
            pending.delete(cancel);
            reject(error);
          },
        };
        try {
          forward(load(), slot);
        } catch (error) {
          slot.current?.reject(error);
        }
      });
    },
    cancel() {
      for (const cancel of pending) cancel();
      pending.clear();
    },
  };
}
