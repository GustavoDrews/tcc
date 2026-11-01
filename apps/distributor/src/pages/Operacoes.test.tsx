// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HASH } from "../test/dadosTeste";
import { renderizarComo } from "../test/renderizarComo";
import { Operacoes } from "./Operacoes";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const operacao = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  tipo: "criar_cobranca",
  estado: "confirmada",
  solicitadoPor: "00000000-0000-0000-0000-000000000003",
  usuarioSolicitante: "maria",
  parametros: { idMedidor: 4, indiceLeituraInicial: 0, indiceLeituraFinal: 2, vencimento: 1_900_000_000 },
  enderecoAssinante: null,
  nonce: 3,
  hashTransacao: HASH(0xab),
  numeroBloco: 12,
  resultado: { idCobranca: 9 },
  codigoErro: null,
  mensagemErro: null,
  criadoEm: "2026-10-29T12:00:00Z",
  atualizadoEm: "2026-10-29T12:00:00Z",
  confirmadoEm: "2026-10-29T12:00:02Z",
  ...extra
});

// As opções dos filtros repetem os textos das linhas: as consultas valem só dentro da tabela.
const tabela = async () => within(await screen.findByRole("table"));

describe("página de operações", () => {
  it("mostra quem pediu, o que foi feito e a transação; o gerente vê as de todos", async () => {
    renderizarComo("gerente", <Operacoes />, { "GET /v1/operacoes": { json: [operacao("a")] } });
    const linhas = await tabela();
    expect(await linhas.findByText("maria")).toBeTruthy();
    expect(linhas.getByText("Cobrança criada")).toBeTruthy();
    expect(linhas.getByText("Solicitante")).toBeTruthy();
    expect(linhas.getByText(/medidor #4, leituras 0 a 2 → cobrança #9/)).toBeTruthy();
    expect(linhas.getByText("Confirmada")).toBeTruthy();
    expect(linhas.getByTitle(HASH(0xab))).toBeTruthy();
  });

  it("o funcionário só vê as próprias operações, sem a coluna de solicitante", async () => {
    renderizarComo("funcionario", <Operacoes />, { "GET /v1/operacoes": { json: [operacao("a")] } });
    const linhas = await tabela();
    expect(await linhas.findByText("Cobrança criada")).toBeTruthy();
    expect(linhas.queryByText("Solicitante")).toBeNull();
    expect(screen.getByText(/As operações que você pediu/)).toBeTruthy();
  });

  it("operação que falhou mostra o motivo", async () => {
    renderizarComo("gerente", <Operacoes />, {
      "GET /v1/operacoes": { json: [operacao("f", { estado: "falhou", hashTransacao: null, resultado: null, codigoErro: "simulacao_reverteu", mensagemErro: "Este período de leituras já foi cobrado." })] }
    });
    const linhas = await tabela();
    expect(await linhas.findByText("Falhou")).toBeTruthy();
    expect(linhas.getByText("Este período de leituras já foi cobrado.")).toBeTruthy();
  });

  it("resultado desconhecido pode ser conferido na rede, sem reenviar nada", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("gerente", <Operacoes />, {
      "GET /v1/operacoes": { json: [operacao("u", { estado: "desconhecida", resultado: null })] },
      "GET /v1/operacoes/u": { json: operacao("u") }
    });
    const linhas = await tabela();
    await linhas.findByText("Resultado desconhecido");
    await usuario.click(linhas.getByRole("button", { name: "Conferir na rede" }));
    expect(await linhas.findByText("Confirmada")).toBeTruthy();
    expect(linhas.queryByRole("button", { name: "Conferir na rede" })).toBeNull();
    expect(falso.chamadas.filter((chamada) => chamada.metodo !== "GET")).toHaveLength(0);
  });

  it("filtro de estado e de operação é enviado à API", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("gerente", <Operacoes />, { "GET /v1/operacoes": { json: [] } });
    await screen.findByText("Nenhuma operação com este filtro");
    await usuario.selectOptions(screen.getByLabelText("Estado"), "falhou");
    await usuario.selectOptions(screen.getByLabelText("Operação"), "cancelar_cobranca");
    await waitFor(() => {
      const ultimo = falso.chamadasPara("GET", "/v1/operacoes").at(-1)!;
      expect(ultimo.busca.get("estado")).toBe("falhou");
      expect(ultimo.busca.get("tipo")).toBe("cancelar_cobranca");
    });
  });
});
