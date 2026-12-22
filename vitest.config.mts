import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  test: {
    globals: true,
    environment: "node",
    setupFiles: ["./tests/helpers/env.ts", "./tests/helpers/mocks.ts"],
    exclude: [...configDefaults.exclude, "**/.runtime/**"],
    // Integration tests share one disposable database.
    fileParallelism: false,
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/config/**"],
    },
  },
});
