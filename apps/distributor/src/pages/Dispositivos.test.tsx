// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { visaoMedidor } from "../test/dadosTeste";
import { Dispositivos } from "./Dispositivos";
import { Medidores } from "./Medidores";
import type { AcoesAdministrador } from "../App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const medidores = [
  visaoMedidor({ id: 1n, versaoFirmware: 10000n }),
  visaoMedidor({ id: 2n, versaoFirmware: 10100n }),
  visaoMedidor({ id: 3n, versaoFirmware: 0n, cliente: null, provisionado: false })
];
const ids = () => screen.getAllByRole("row").slice(1).map((linha) => within(linha).getAllByRole("cell")[0].textContent);

function capturarCsv() {
  const blobs: Blob[] = [];
  Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:csv"; }, revokeObjectURL: () => undefined });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  return () => new Promise<string[]>((resolve) => {
    const leitor = new FileReader();
    leitor.onload = () => resolve((leitor.result as string).trim().split("\r\n"));
    leitor.readAsText(blobs.at(-1)!);
  });
}

describe("Dispositivos: filtros e exportação locais", () => {
  it("filtra pela versão do firmware informada no cadastro e pela ativação pendente", async () => {
    const usuario = userEvent.setup();
    render(<Dispositivos medidores={medidores} />);
    await usuario.selectOptions(screen.getByLabelText("Versão do firmware"), "10100");
    expect(ids()).toEqual(["DEV-2"]);
    await usuario.click(screen.getByRole("button", { name: "Limpar filtros" }));
    await usuario.selectOptions(screen.getByLabelText("Ativação"), "aguardando");
    expect(ids()).toEqual(["DEV-3"]);
    await usuario.selectOptions(screen.getByLabelText("Versão do firmware"), "0");
    expect(ids()).toEqual(["DEV-3"]);
  });

  it("exporta as linhas filtradas com chave e versão do firmware", async () => {
    const usuario = userEvent.setup();
    const lido = capturarCsv();
    render(<Dispositivos medidores={medidores} />);
    await usuario.selectOptions(screen.getByLabelText("Versão do firmware"), "10000");
    await usuario.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const linhasTexto = await lido();
    expect(linhasTexto).toHaveLength(2);
    expect(linhasTexto[1].split(";").slice(0, 2)).toEqual(["1", "DEV-1"]);
    expect(linhasTexto[1]).toContain("v1.0.0");
  });
});

describe("Medidores: proposta de troca de cliente só após confirmação", () => {
  const acoes: AcoesAdministrador = { enviar: vi.fn(), encontrarRecibo: vi.fn(), lerEstadoMedidor: vi.fn(), atualizar: vi.fn(), setOperacaoRodando: vi.fn() };
  const NOVO = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

  function renderizarMedidores() {
    const onAssociar = vi.fn();
    render(<Medidores acoes={acoes} disabled={false} carregando={false} medidores={medidores} onAssociar={onAssociar} onTrocaCliente={vi.fn()} onDefinirVersaoFirmware={vi.fn()} onRegularizarViolacao={vi.fn()} onDefinirAtivo={vi.fn()} retrato={null} />);
    return onAssociar;
  }

  async function abrirDetalhe(usuario: ReturnType<typeof userEvent.setup>, id: string) {
    const linha = screen.getAllByRole("row").find((entrada) => within(entrada).queryByText(id))!;
    await usuario.click(within(linha).getAllByRole("cell")[0]);
    const campo = screen.getByLabelText(/carteira do cliente/i);
    await usuario.clear(campo);
    await usuario.type(campo, NOVO);
    await usuario.click(screen.getByRole("button", { name: /^(Associar|Propor troca)$/ }));
  }

  it("com cliente atual: cancelar não grava; confirmar propõe uma única vez", async () => {
    const usuario = userEvent.setup();
    const onAssociar = renderizarMedidores();
    await abrirDetalhe(usuario, "#1");
    expect(screen.getByText(/aviso público por 7 dias \(ou vale antes, se o cliente atual aceitar\)/)).toBeTruthy();
    expect(onAssociar).not.toHaveBeenCalled();
    await usuario.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onAssociar).not.toHaveBeenCalled();

    await usuario.click(screen.getByRole("button", { name: "Propor troca" }));
    await usuario.click(screen.getByRole("button", { name: "Confirmar proposta" }));
    expect(onAssociar).toHaveBeenCalledTimes(1);
    expect(onAssociar).toHaveBeenCalledWith(1n, NOVO);
  });

  it("sem cliente: associa direto, uma vez", async () => {
    const usuario = userEvent.setup();
    const onAssociar = renderizarMedidores();
    await abrirDetalhe(usuario, "#3");
    expect(screen.queryByRole("button", { name: "Confirmar proposta" })).toBeNull();
    expect(onAssociar).toHaveBeenCalledTimes(1);
  });

  it("filtra medidores sem cliente", async () => {
    const usuario = userEvent.setup();
    renderizarMedidores();
    await usuario.selectOptions(screen.getByLabelText("Cliente"), "without");
    expect(ids()).toEqual(["#3"]);
  });
});
