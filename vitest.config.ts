import { configDefaults, defineConfig } from "vitest/config";

// Archived source snapshots are build evidence, not additional test suites.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, "**/.tools/**"] },
});
