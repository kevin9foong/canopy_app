/**
 * A busy page learns late which panes are in view, and it has no idle time.
 * A test holds both, and lets them go in the order in which they came.
 */
export function latePage() {
  let held: (() => void)[] | undefined;
  const sight = new Map<Element, boolean>();
  const Sight = window.IntersectionObserver;
  window.IntersectionObserver = class extends Sight {
    constructor(
      tell: IntersectionObserverCallback,
      options?: IntersectionObserverInit,
    ) {
      super((entries, observer) => {
        const run = () => {
          for (const entry of entries)
            sight.set(entry.target, entry.isIntersecting);
          tell(entries, observer);
        };
        if (held) held.push(run);
        else run();
      }, options);
    }
  };
  // WebKit has no idle callback.
  const idle = window.requestIdleCallback?.bind(window);
  if (idle)
    window.requestIdleCallback = (run, options) => {
      if (!held) return idle(run, options);
      held.push(() => idle(run, options));
      return 0;
    };
  return {
    hold() {
      held ??= [];
    },
    letGo() {
      const runs = held ?? [];
      held = undefined;
      for (const run of runs) run();
    },
    /** Whether the terminal of this pane was told that it is in view. A
     * pane of another tab is not in the document. */
    inView(pane: number) {
      for (const [target, seen] of sight) {
        const owner = target.closest<HTMLElement>("[data-pane]");
        if (owner?.dataset.pane === String(pane)) return seen;
      }
    },
  };
}
