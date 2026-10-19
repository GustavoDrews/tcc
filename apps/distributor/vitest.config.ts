import { configDefaults, defineConfig } from "vitest/config";
import { dedupe } from "./vite.config";

// `npm test` runs unit tests only; `npm run test:integration` (--mode integration) runs only the Anvil suites
// and fails when no node is reachable, so it can never be reported as silently skipped.
const anvilSuite = "src/**/*.integration.test.{ts,tsx}";

export default defineConfig(({ mode }) => {
  const integration = mode === "integration";
  return {
    // Os testes de @tcc/ui ficam fora da raiz do app e importam react/testing-library daqui.
    server: { fs: { allow: ["../.."] } },
    resolve: { dedupe: [...dedupe, "@testing-library/react", "@testing-library/user-event"] },
    test: {
      environment: "node",
      include: integration ? [anvilSuite] : ["src/**/*.test.{ts,tsx}", "../../packages/ui/src/**/*.test.{ts,tsx}"],
      exclude: integration ? configDefaults.exclude : [...configDefaults.exclude, anvilSuite],
      // As suítes de integração compartilham um Anvil por job: arquivos rodam em série.
      fileParallelism: !integration,
      testTimeout: integration ? 60_000 : 5_000,
      hookTimeout: integration ? 120_000 : 10_000
    }
  };
});
