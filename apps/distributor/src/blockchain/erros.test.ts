import { describe, expect, it } from "vitest";
import { ErroApi } from "../auth/api";
import { classificarFalha } from "./erros";

const api = (status: number, codigo: string, detalhes?: Record<string, unknown>) => new ErroApi(status, codigo, `msg ${codigo}`, detalhes);

describe("erros da API de operações", () => {
  it("falha de comunicação e operação pendente são recuperáveis", () => {
    expect(classificarFalha(api(0, "erro_rede"))).toMatchObject({ tipo: "rede", recuperavel: true });
    expect(classificarFalha(api(503, "chain_indisponivel"))).toMatchObject({ tipo: "rede", recuperavel: true });
    expect(classificarFalha(api(503, "operacao_pendente"))).toMatchObject({ tipo: "rede", recuperavel: true, mensagem: "msg operacao_pendente" });
  });

  it("regra do contrato recusada pela API usa a mesma tradução da simulação no navegador", () => {
    expect(classificarFalha(api(409, "contrato_reverteu", { erroContrato: "CobrancaJaExiste" }))).toMatchObject({
      tipo: "contrato",
      recuperavel: false,
      nomeErro: "CobrancaJaExiste",
      mensagem: "Este período de leituras já foi cobrado."
    });
    expect(classificarFalha(api(409, "contrato_reverteu", { erroContrato: "Inexistente" })).mensagem).toBe("A operação não foi aceita.");
  });

  it("conta operacional sem autorização aponta para o administrador, com o nome do erro do contrato", () => {
    expect(classificarFalha(api(503, "relayer_nao_autorizado"))).toMatchObject({ tipo: "contrato", nomeErro: "ApenasOperador" });
    expect(classificarFalha(api(503, "relayer_sem_saldo"))).toMatchObject({ tipo: "outro", mensagem: "msg relayer_sem_saldo" });
  });

  it("403 e 422 têm texto próprio; o resto mostra a mensagem da API", () => {
    expect(classificarFalha(api(403, "proibido")).mensagem).toBe("Seu perfil não tem permissão para esta operação.");
    expect(classificarFalha(api(422, "erro_validacao")).mensagem).toBe("Os dados informados não foram aceitos pelo servidor.");
    expect(classificarFalha(api(404, "nao_encontrado")).mensagem).toBe("msg nao_encontrado");
  });
});
