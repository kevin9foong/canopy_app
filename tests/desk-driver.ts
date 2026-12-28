import type { Page } from "playwright-core";
type Controls = Window["canopyDesk"];

// Playwright serializes the arguments across the page boundary. Keep each
// method paired with its own parameter tuple and result at the call site.
export function deskDriver(page: Page) {
  return <K extends keyof Controls>(
    name: K,
    ...args: Parameters<Controls[K]>
  ) =>
    page.evaluate(
      ([name, args]) =>
        (
          window.canopyDesk[name] as (
            ...values: unknown[]
          ) => ReturnType<Controls[K]>
        )(...args),
      [name, args] as const,
    );
}
