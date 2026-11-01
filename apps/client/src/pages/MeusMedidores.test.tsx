// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { stringToHex } from "viem";
import type { Medidor } from "@tcc/types/src/index";
import type { VisaoMedidorCliente } from "../blockchain/registro";
import { quantidadeTransferenciasPendentes, tempoAte } from "../transfer/transferencia";
import { MeusMedidores } from "./MeusMedidores";

afterEach(cleanup);

const AGORA = 1_800_000_000n;
const CARTEIRA_NOVA = "0x00000000000000000000000000000000000000Ab";

function visao(id: bigint, alteracoes: Partial<VisaoMedidorCliente> = {}): VisaoMedidorCliente {
  return {
    medidor: { id, idDispositivo: stringToHex(`DEMO-00${id}`, { size: 32 }), ativo: true, ultimaSequencia: 0n, violacaoDetectada: false, versaoFirmware: 10400n } as Medidor,
    leituras: [],
    trocaCliente: { cliente: "0x0000000000000000000000000000000000000000", propostaEm: 0n, efetivaEm: 0n },
    ...alteracoes
  };
}

function renderizarPagina(medidores: VisaoMedidorCliente[], agora = AGORA) {
  const aceito: Array<[bigint, string]> = [];
  render(<MeusMedidores ocupado={false} medidores={medidores} agora={agora} onAceitarTransferencia={(idMedidor, novoCliente) => aceito.push([idMedidor, novoCliente])} />);
  return aceito;
}

describe("Medidor (cliente)", () => {
  it("mostra a versão do software informada no cadastro, sem estado de atualização", () => {
    renderizarPagina([visao(1n)]);
    expect(screen.getByText("Versão do software")).toBeTruthy();
    expect(screen.getByText("v1.4.0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mais sobre: Versão do software" }));
    expect(screen.getByRole("tooltip").textContent).toMatch(/informada pela distribuidora no cadastro/);
    expect(screen.queryByText(/Código do software/)).toBeNull();
    expect(screen.queryByText(/Envio de leituras/)).toBeNull();
    expect(screen.queryByText("Transferência do medidor para outra carteira")).toBeNull();
  });

  it("conta transferências pendentes e formata o prazo", () => {
    const transferencia = visao(4n, { trocaCliente: { cliente: CARTEIRA_NOVA, propostaEm: AGORA - 60n, efetivaEm: AGORA + 2n * 86_400n } });
    expect(quantidadeTransferenciasPendentes([transferencia, visao(1n)])).toBe(1);
    expect(tempoAte(AGORA + 3n * 86_400n + 7_200n, AGORA)).toBe("3 dias e 2 h");
    expect(tempoAte(AGORA + 90n * 60n, AGORA)).toBe("1 h e 30 min");
    expect(tempoAte(AGORA, AGORA)).toBe("prazo encerrado");
  });

  it("transferência do medidor: mostra a nova carteira e o prazo e pede confirmação antes de aceitar", async () => {
    const usuario = userEvent.setup();
    const aceito = renderizarPagina([visao(4n, { trocaCliente: { cliente: CARTEIRA_NOVA, propostaEm: AGORA - 60n, efetivaEm: AGORA + 2n * 86_400n } })]);
    const cartao = screen.getByText("Transferência do medidor para outra carteira").closest(".atualizacao-cartao") as HTMLElement;
    expect(within(cartao).getByText(CARTEIRA_NOVA)).toBeTruthy();
    expect(within(cartao).getByText(/faltam 2 dias/)).toBeTruthy();
    expect(within(cartao).queryByRole("button", { name: "Recusar" })).toBeNull();
    await usuario.click(within(cartao).getByRole("button", { name: "Aceitar transferência agora" }));
    expect(aceito).toEqual([]);
    await usuario.click(within(cartao).getByRole("button", { name: "Confirmar transferência" }));
    expect(aceito).toEqual([[4n, CARTEIRA_NOVA]]);
  });
});
