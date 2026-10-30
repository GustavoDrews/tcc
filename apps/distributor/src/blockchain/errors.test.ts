import { describe, expect, it } from "vitest";
import { ApiError } from "../auth/api";
import { classifyFailure } from "./errors";

const api = (status: number, code: string, details?: Record<string, unknown>) => new ApiError(status, code, `msg ${code}`, details);

describe("erros da API de operações", () => {
  it("falha de comunicação e operação pendente são recuperáveis", () => {
    expect(classifyFailure(api(0, "network_error"))).toMatchObject({ kind: "network", recoverable: true });
    expect(classifyFailure(api(503, "chain_unavailable"))).toMatchObject({ kind: "network", recoverable: true });
    expect(classifyFailure(api(503, "operation_pending"))).toMatchObject({ kind: "network", recoverable: true, message: "msg operation_pending" });
  });

  it("regra do contrato recusada pela API usa a mesma tradução da simulação no navegador", () => {
    expect(classifyFailure(api(409, "contract_reverted", { contractError: "BillAlreadyExists" }))).toMatchObject({
      kind: "contract",
      recoverable: false,
      errorName: "BillAlreadyExists",
      message: "Este período de leituras já foi cobrado."
    });
    expect(classifyFailure(api(409, "contract_reverted", { contractError: "Inexistente" })).message).toBe("A operação não foi aceita.");
  });

  it("conta operacional sem autorização aponta para o administrador, com o nome do erro do contrato", () => {
    expect(classifyFailure(api(503, "relayer_not_authorized"))).toMatchObject({ kind: "contract", errorName: "NotOperator" });
    expect(classifyFailure(api(503, "relayer_without_funds"))).toMatchObject({ kind: "other", message: "msg relayer_without_funds" });
  });

  it("403 e 422 têm texto próprio; o resto mostra a mensagem da API", () => {
    expect(classifyFailure(api(403, "forbidden")).message).toBe("Seu perfil não tem permissão para esta operação.");
    expect(classifyFailure(api(422, "validation_error")).message).toBe("Os dados informados não foram aceitos pelo servidor.");
    expect(classifyFailure(api(404, "not_found")).message).toBe("msg not_found");
  });
});
