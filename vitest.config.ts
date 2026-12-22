import { configDefaults, defineConfig } from "vitest/config";

// Skip archived builds. Local evidence audits use node --test separately.
export default defineConfig({
  test: {
    exclude: [
      ...configDefaults.exclude,
      "**/.tools/**",
      "evidence/**/*.test.cjs",
    ],
  },
});
