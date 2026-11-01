import { configDefaults, defineConfig } from "vitest/config";
import { dedupe } from "./vite.config";

// `npm test` roda só os testes unitários; `npm run test:integracao` (--mode integracao) roda só as suítes do
// Anvil e falha quando nenhum nó responde, então nunca aparece como silenciosamente pulada.
const suiteAnvil = "src/**/*.integration.test.{ts,tsx}";

export default defineConfig(({ mode }) => {
  const integracao = mode === "integracao";
  return {
    // Os testes de @tcc/ui ficam fora da raiz do app e importam react/testing-library daqui.
    server: { fs: { allow: ["../.."] } },
    resolve: { dedupe: [...dedupe, "@testing-library/react", "@testing-library/user-event"] },
    test: {
      environment: "node",
      include: integracao ? [suiteAnvil] : ["src/**/*.test.{ts,tsx}", "../../packages/ui/src/**/*.test.{ts,tsx}"],
      exclude: integracao ? configDefaults.exclude : [...configDefaults.exclude, suiteAnvil],
      // As suítes de integração compartilham um Anvil por job: arquivos rodam em série.
      fileParallelism: !integracao,
      testTimeout: integracao ? 60_000 : 5_000,
      hookTimeout: integracao ? 120_000 : 10_000
    }
  };
});
