import solidPlugin from "@solidjs/vite-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import { TEST_TIMEOUT_MS } from "./src/backend/test-deadlines";
import { DOM_TESTS, EXCLUDED_TESTS, INPUTS_OF_EVERY_TEST, NODE_TESTS, RENDERER_TESTS } from "./tools/vitest/test-files";

const FULL_RUN_INPUTS = [
  ...INPUTS_OF_EVERY_TEST,
  "**/tools/**",
  "**/src/backend/released-schemas/**",
  "**/.github/workflows/ci.yml",
];

export default defineConfig({
  plugins: [solidPlugin()],
  test: {
    execArgv: ["--disable-warning=ExperimentalWarning"],
    globals: true,
    restoreMocks: true,
    vmMemoryLimit: "1GiB",
    globalSetup: ["./tools/vitest/work-slot-global-setup.ts"],
    forceRerunTriggers: process.env.CI ? FULL_RUN_INPUTS : [],
    onConsoleLog(log) {
      if (log.includes("[STRICT_READ_UNTRACKED]")) return false;
    },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          testTimeout: TEST_TIMEOUT_MS,
          setupFiles: ["./tools/vitest/hermetic-setup.ts"],
          include: NODE_TESTS,
          exclude: [...configDefaults.exclude, ...DOM_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: "renderer",
          pool: "vmThreads",
          environment: "jsdom",
          testTimeout: TEST_TIMEOUT_MS,
          include: [...RENDERER_TESTS, ...DOM_TESTS],
          globalSetup: ["./tools/vitest/hermetic-global-setup.ts"],
          setupFiles: ["./tools/vitest/hermetic-setup.ts", "./src/renderer/src/setupTests.ts"],
        },
      },
    ],
    exclude: [...configDefaults.exclude, ...EXCLUDED_TESTS],
  },
});
