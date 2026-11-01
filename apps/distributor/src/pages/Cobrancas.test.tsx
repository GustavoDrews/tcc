// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { AcoesAdministrador } from "../App";
import type { RetratoRegistro } from "../blockchain/registro";
import { CLIENTE, cobranca } from "../test/dadosTeste";
import { Cobrancas } from "./Cobrancas";

const OUTRO: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const DIA = 86_400n;
const agora = BigInt(Math.floor(Date.now() / 1000));

// Captura o CSV que seria baixado (Blob → texto), sem tocar em rede nem contrato.
function capturarCsv() {
  const blobs: Blob[] = [];
  Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:csv"; }, revokeObjectURL: () => undefined });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  // O Blob do jsdom não tem .text(): lê com FileReader.
  const texto = (blob: Blob) => new Promise<string>((resolve) => {
    const leitor = new FileReader();
    leitor.onload = () => resolve(leitor.result as string);
    leitor.readAsText(blob);
  });
  return async () => (await texto(blobs.at(-1)!)).replace(/^\uFEFF/, "").trim().split("\r\n");
}

const cobrancas = [
  { ...cobranca(1n, 1n, 0n, 1n, true), pagaEm: agora - DIA },
  { ...cobranca(2n, 2n, 0n, 1n), cliente: OUTRO, valorWei: 12_345_678_901_234_567n, vencimento: agora + 3n * DIA },
  { ...cobranca(3n, 2n, 1n, 2n), cliente: OUTRO, valorWei: 20_000n, vencimento: agora + 20n * DIA },
  { ...cobranca(4n, 1n, 1n, 2n), vencimento: agora - DIA }
];
// Cancelada com o mesmo período de #4 já refaturado: fica no histórico, fora de pendências e totais.
const comCanceladas = [...cobrancas, { ...cobranca(5n, 1n, 1n, 2n, false, true), valorWei: 99_000n, vencimento: agora + DIA }];

function renderizarCobrancas(linhas = cobrancas, onCancelarCobranca = vi.fn()) {
  const acoes: AcoesAdministrador = {
    enviar: vi.fn(), encontrarRecibo: vi.fn(), lerEstadoMedidor: vi.fn(), atualizar: vi.fn(), setOperacaoRodando: vi.fn()
  };
  const onCriarCobranca = vi.fn();
  const onDefinirTarifa = vi.fn();
  const retrato: RetratoRegistro = {
    owner: CLIENTE, tarifaWeiPorWh: 100n, medidores: [], cobrancas: linhas,
    timestampChain: agora
  };
  render(<Cobrancas acoes={acoes} cobrancas={linhas} disabled={false} medidores={[]} onCriarCobranca={onCriarCobranca} onCancelarCobranca={onCancelarCobranca} onDefinirTarifa={onDefinirTarifa} retrato={retrato} tarifaWeiPorWh={100n} />);
  // Filtrar e exportar nunca escrevem nem consultam o contrato.
  const semChamadasChain = () => {
    for (const fn of [acoes.enviar, acoes.encontrarRecibo, acoes.lerEstadoMedidor, acoes.atualizar, onCriarCobranca, onDefinirTarifa]) expect(fn).not.toHaveBeenCalled();
  };
  return { semChamadasChain };
}

const ids = () => screen.getAllByRole("row").slice(1).map((linha) => within(linha).getAllByRole("cell")[0].textContent);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Cobranças (distribuidora): filtros e exportação locais", () => {
  it("combina medidor, status e vencimento; limpa filtros e mostra totais do recorte", async () => {
    const usuario = userEvent.setup();
    const { semChamadasChain } = renderizarCobrancas();
    expect(ids()).toEqual(["#4", "#3", "#2", "#1"]);

    await usuario.selectOptions(screen.getByLabelText("Medidor"), "2");
    expect(ids()).toEqual(["#3", "#2"]);
    expect(screen.getByText("2 de 4")).toBeTruthy();
    await usuario.selectOptions(screen.getByLabelText("Vencimento"), "7");
    expect(ids()).toEqual(["#2"]);
    expect(document.querySelector(".ui-tabela-resumo")?.textContent).toContain("1 cobrança");

    await usuario.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(ids()).toHaveLength(4);
    await usuario.selectOptions(screen.getByLabelText("Status"), "vencida");
    expect(ids()).toEqual(["#4"]);
    await usuario.selectOptions(screen.getByLabelText("Cliente"), OUTRO.toLowerCase());
    expect(screen.getByText("Nenhum resultado para a busca ou filtro atual.")).toBeTruthy();
    semChamadasChain();
  });

  it("exporta só as linhas filtradas, com valor exato em wei e ETH decimal com vírgula", async () => {
    const usuario = userEvent.setup();
    const lido = capturarCsv();
    const { semChamadasChain } = renderizarCobrancas();
    await usuario.selectOptions(screen.getByLabelText("Cliente"), OUTRO.toLowerCase());
    await usuario.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const linhasTexto = await lido();
    expect(linhasTexto[0]).toBe("Cobrança;Medidor;Cliente;Referência;Início do período;Fim do período;Consumo (kWh);Tarifa (wei/Wh);Valor (ETH);Valor (wei);Vencimento;Status;Pago em");
    expect(linhasTexto).toHaveLength(3);
    expect(linhasTexto.map((linha) => linha.split(";")[0])).toEqual(["Cobrança", "3", "2"]);
    const linha2 = linhasTexto[2].split(";");
    expect(linha2[2]).toBe(OUTRO);
    expect(linha2[6]).toBe("0,1");
    expect(linha2[8]).toBe("0,012345678901234567");
    expect(linha2[9]).toBe("12345678901234567");
    semChamadasChain();
  });

  it("o diálogo de tarifa só abre e fecha sem escrever", async () => {
    const usuario = userEvent.setup();
    const { semChamadasChain } = renderizarCobrancas();
    await usuario.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    await usuario.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    semChamadasChain();
  });
});

describe("Cobranças (distribuidora): cancelamento", () => {
  const linha = (id: string) => screen.getAllByRole("row").find((entrada) => within(entrada).queryAllByRole("cell")[0]?.textContent === id)!;

  it("só cobranças em aberto (inclusive vencidas) oferecem cancelar; cancelada aparece como Cancelada", () => {
    renderizarCobrancas(comCanceladas);
    expect(within(linha("#1")).queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull(); // paga
    expect(within(linha("#5")).queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull(); // já cancelada
    expect(within(linha("#5")).getByText("Cancelada")).toBeTruthy();
    for (const id of ["#2", "#3", "#4"]) expect(within(linha(id)).getByRole("button", { name: `Cancelar cobrança ${id}` })).toBeTruthy();
  });

  it("canceladas ficam fora dos totais e dos filtros de pendência, mas no filtro próprio", async () => {
    const usuario = userEvent.setup();
    const { semChamadasChain } = renderizarCobrancas(comCanceladas);
    const resumo = () => document.querySelector(".ui-tabela-resumo")?.textContent ?? "";
    // Total válido = 10.000 (#1) + 12.345.678.901.234.567 (#2) + 20.000 (#3) + 10.000 (#4); #5 (99.000) fora.
    expect(resumo()).toContain("5 cobranças");
    expect(resumo()).toContain("1 cancelada, fora dos totais");
    expect(resumo()).toContain("(3)");
    await usuario.selectOptions(screen.getByLabelText("Status"), "pendente");
    expect(ids()).toEqual(["#3", "#2"]);
    await usuario.selectOptions(screen.getByLabelText("Status"), "cancelada");
    expect(ids()).toEqual(["#5"]);
    await usuario.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await usuario.selectOptions(screen.getByLabelText("Vencimento"), "7");
    expect(ids()).toEqual(["#2"]); // #5 vence amanhã, mas não é pendência
    semChamadasChain();
  });

  it("exige motivo, mostra os dados e o aviso de que não há reembolso, e envia id + motivo", async () => {
    const usuario = userEvent.setup();
    const onCancelarCobranca = vi.fn();
    renderizarCobrancas(cobrancas, onCancelarCobranca);
    await usuario.click(screen.getByRole("button", { name: "Cancelar cobrança #3" }));
    const dialogo = screen.getByRole("dialog");
    expect(within(dialogo).getByText("Cancelar cobrança #3")).toBeTruthy();
    expect(within(dialogo).getByText(OUTRO)).toBeTruthy();
    expect(within(dialogo).getByText(/leituras 1 a 2/)).toBeTruthy();
    expect(within(dialogo).getByText("Ação administrativa, sem reembolso")).toBeTruthy();
    const confirmar = within(dialogo).getByRole("button", { name: "Confirmar cancelamento" }) as HTMLButtonElement;
    expect(confirmar.disabled).toBe(true);
    await usuario.type(within(dialogo).getByLabelText(/Motivo/), "   ");
    expect(confirmar.disabled).toBe(true);
    await usuario.clear(within(dialogo).getByLabelText(/Motivo/));
    await usuario.type(within(dialogo).getByLabelText(/Motivo/), "  Tarifa errada  ");
    await usuario.click(confirmar);
    expect(onCancelarCobranca).toHaveBeenCalledWith(3n, "Tarifa errada");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Voltar fecha sem enviar", async () => {
    const usuario = userEvent.setup();
    const onCancelarCobranca = vi.fn();
    renderizarCobrancas(cobrancas, onCancelarCobranca);
    await usuario.click(screen.getByRole("button", { name: "Cancelar cobrança #2" }));
    await usuario.type(screen.getByLabelText(/Motivo/), "engano");
    await usuario.click(screen.getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onCancelarCobranca).not.toHaveBeenCalled();
  });
});
