import { configDefaults, defineConfig } from "vitest/config";

// `npm test` runs unit tests only; `npm run test:integration` (--mode integration) runs only the Anvil suite
// and fails when no node is reachable, so it can never be reported as silently skipped.
const anvilSuite = "src/**/*.integration.test.ts";

export default defineConfig(({ mode }) => {
  const integration = mode === "integration";
  return {
    test: {
      environment: "node",
      include: integration ? [anvilSuite] : ["src/**/*.test.ts"],
      exclude: integration ? configDefaults.exclude : [...configDefaults.exclude, anvilSuite],
      testTimeout: integration ? 60_000 : 5_000
    }
  };
});
