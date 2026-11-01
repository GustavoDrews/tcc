// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cobranca, Leitura, Medidor } from "@tcc/types/src/index";
import { parseEther, stringToHex } from "viem";
import { ProvedorCotacao, type CotacaoEthBrl } from "@tcc/ui";
import { montarExtrato, uriPagamento } from "../bills/extrato";
import type { VisaoMedidorCliente } from "../blockchain/registro";
import { Cobrancas } from "../pages/Cobrancas";
import { Consumo } from "../pages/Consumo";
import { Inicio } from "../pages/Inicio";
import { MeusMedidores } from "../pages/MeusMedidores";
import { ExtratoCobranca } from "./ExtratoCobranca";

afterEach(cleanup);

const CLIENTE = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const rede = { enderecoRegistro: "0x5FbDB2315678afecb367f032d93F642f64180aa3" as const, chainId: 31337 };

const sp = (iso: string) => BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));

function leitura(indice: number, iso: string, energiaWh: bigint): Leitura {
  return { timestamp: sp(iso), tensaoMv: 220000n, correnteMa: 1000n, potenciaAtivaMw: 220000n, energiaWh, fatorPotencia: 950, sequencia: BigInt(indice + 1), violacaoDetectada: false, hashDados: `0x${(indice + 1).toString(16).padStart(64, "0")}` };
}

function visaoMedidor(leituras: Leitura[], id = 1n): VisaoMedidorCliente {
  return {
    medidor: { id, idDispositivo: stringToHex(`DEMO-00${id}`, { size: 32 }), ativo: true, ultimaSequencia: BigInt(leituras.length), violacaoDetectada: false, versaoFirmware: 10000n } as Medidor,
    leituras,
    trocaCliente: { cliente: "0x0000000000000000000000000000000000000000", propostaEm: 0n, efetivaEm: 0n }
  };
}

const medidor = visaoMedidor([
  leitura(0, "2026-01-10T10:00:00", 10_000n),
  leitura(1, "2026-02-10T10:00:00", 10_130n),
  leitura(2, "2026-03-05T10:00:00", 10_400n),
  leitura(3, "2026-03-20T10:00:00", 10_650n)
]);

const cobranca: Cobranca = {
  id: 2n, idMedidor: 1n, cliente: CLIENTE, inicioPeriodo: medidor.leituras[1].timestamp, fimPeriodo: medidor.leituras[2].timestamp,
  indiceLeituraInicial: 1n, indiceLeituraFinal: 2n, consumoWh: 270n, tarifaWeiPorWh: 150n, valorWei: 40_500n,
  vencimento: 4_000_000_000n, paga: false, criadaEm: 1n, pagaEm: 0n, cancelada: false
};

describe("ExtratoCobranca (segunda via)", () => {
  it("exibe os dados reais da cobrança existente e imprime sem iniciar transação", async () => {
    const usuario = userEvent.setup();
    const requisicao = vi.fn();
    window.ethereum = { request: requisicao, on: vi.fn(), removeListener: vi.fn() } as never;
    const imprimir = vi.fn();
    render(<ExtratoCobranca onFechar={() => undefined} imprimir={imprimir} extrato={montarExtrato(cobranca, [medidor], rede, 1_000n)} />);

    const doc = screen.getByRole("article", { name: "Segunda via da cobrança 2" });
    expect(within(doc).getByText("Cobrança #2")).toBeTruthy();
    expect(within(doc).getByText(/Medidor #1 · DEMO-001/)).toBeTruthy();
    expect(within(doc).getByText("0,270 kWh")).toBeTruthy();
    expect(within(doc).getByText("40.500 wei")).toBeTruthy();
    expect(within(doc).getByText("270 Wh × 150 wei/Wh")).toBeTruthy();
    expect(within(doc).getByText("10.130 Wh")).toBeTruthy();
    expect(within(doc).getByText("10.400 Wh")).toBeTruthy();
    // Layout de fatura: Ref. (mês da leitura atual) · Total a pagar · Vencimento; leitura anterior | atual | nº de dias.
    expect(within(doc).getByText("03/2026")).toBeTruthy();
    expect(doc.textContent).not.toContain("Ref.");
    expect(within(doc).getByText("Total a pagar (ETH)")).toBeTruthy();
    const leituras = within(doc).getByRole("table");
    expect(within(leituras).getAllByRole("columnheader").map((celula) => celula.textContent)).toEqual(["Leitura anterior", "Leitura atual", "Nº de dias", "Consumo"]);
    expect(within(leituras).getByText("23")).toBeTruthy(); // 10/02 → 05/03
    expect(doc.textContent).not.toMatch(/Próxima leitura/i);
    expect(within(doc).getByText(/Leitura anterior · nº 1/)).toBeTruthy();
    expect(within(doc).getByText(/Leitura atual · nº 2/)).toBeTruthy();
    expect(within(doc).getByText(/conferido com as leituras registradas/)).toBeTruthy();
    expect(within(doc).getByText("Em aberto")).toBeTruthy();
    expect(within(doc).getByText(rede.enderecoRegistro)).toBeTruthy();
    expect(doc.textContent).toContain("não é boleto");
    expect(within(doc).getByText(`ethereum:${rede.enderecoRegistro}@31337/pagarCobranca?uint256=2&value=40500`)).toBeTruthy();
    expect(await within(doc).findByRole("img", { name: "QR code de pagamento" })).toBeTruthy();
    expect(doc.textContent).not.toMatch(/\bPIX\b/);

    await usuario.click(screen.getByRole("button", { name: "Imprimir / Salvar PDF" }));
    expect(imprimir).toHaveBeenCalledTimes(1);
    expect(requisicao).not.toHaveBeenCalled();
  });

  it("gera a URI EIP-681 com o valor exato da cobrança", () => {
    expect(uriPagamento(montarExtrato(cobranca, [medidor], rede, 1_000n)))
      .toBe("ethereum:0x5FbDB2315678afecb367f032d93F642f64180aa3@31337/pagarCobranca?uint256=2&value=40500");
  });

  it("gera recibo, sem QR, para cobrança paga", () => {
    const paga = montarExtrato({ ...cobranca, paga: true, pagaEm: 2_000n }, [medidor], rede, 3_000n);
    const hash = `0x${"ab".repeat(32)}` as const;
    const { rerender } = render(<ExtratoCobranca onFechar={() => undefined} txPagamento={hash} extrato={paga} />);
    const doc = screen.getByRole("article", { name: "Recibo da cobrança 2" });
    expect(within(doc).getByText("Valor pago (ETH)")).toBeTruthy();
    expect(within(doc).getByText(hash)).toBeTruthy();
    expect(within(doc).queryByRole("img")).toBeNull();
    expect(doc.textContent).not.toContain("Segunda via");
    rerender(<ExtratoCobranca onFechar={() => undefined} extrato={paga} />);
    expect(within(screen.getByRole("article")).getByText("Indisponível nesta consulta")).toBeTruthy();
  });

  it("indica status pago/vencido e campos indisponíveis", () => {
    const { rerender } = render(<ExtratoCobranca onFechar={() => undefined} extrato={montarExtrato({ ...cobranca, paga: true, pagaEm: 2_000n }, [medidor], rede, 1_000n)} />);
    expect(screen.getByText("Paga")).toBeTruthy();
    expect(screen.getByText(/Paga em/)).toBeTruthy();
    rerender(<ExtratoCobranca onFechar={() => undefined} extrato={montarExtrato({ ...cobranca, vencimento: 10n }, [], rede, 1_000n)} />);
    expect(screen.getByText("Vencida")).toBeTruthy();
    expect(screen.getAllByText("Indisponível nesta consulta")).toHaveLength(2);
    expect(screen.getByText(/leituras do período indisponíveis/)).toBeTruthy();
  });
});

describe("Equivalente em R$ (cotação informativa)", () => {
  const agoraS = () => BigInt(Math.floor(Date.now() / 1000));
  const cotacao = (idadeS = 60n): CotacaoEthBrl => ({ precoBrlE8: 12_000n * 10n ** 8n, fonteAtualizadaEm: agoraS() - idadeS, buscadoEm: agoraS(), fonte: "CoinGecko" });
  const grande = { ...cobranca, valorWei: parseEther("0.02") };
  const comCotacao = (node: ReactNode, buscarCotacao: () => Promise<CotacaoEthBrl>) => <ProvedorCotacao buscarCotacao={buscarCotacao}>{node}</ProvedorCotacao>;

  it("segunda via mostra o valor devido em ETH e o equivalente aproximado em R$ com cotação e horário", async () => {
    const buscarCotacao = vi.fn(async () => cotacao());
    render(comCotacao(<ExtratoCobranca onFechar={() => undefined} extrato={montarExtrato(grande, [medidor], rede, 1_000n)} />, buscarCotacao));
    const doc = screen.getByRole("article", { name: "Segunda via da cobrança 2" });
    expect(within(doc).getByText("Total a pagar (ETH)")).toBeTruthy();
    expect(within(doc).getAllByText("0.02 ETH").length).toBeGreaterThan(0);
    expect(await within(doc).findByText("≈ R$ 240,00")).toBeTruthy();
    expect(within(doc).getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH · fonte CoinGecko · atualizada em/)).toBeTruthy();
    expect(within(doc).getByText(/não altera o valor devido em ETH/)).toBeTruthy();
    expect(within(doc).getByText(/value=20000000000000000/)).toBeTruthy();
    expect(buscarCotacao).toHaveBeenCalledTimes(1);
  });

  it("sem cotação a segunda via continua com o valor em ETH e avisa a indisponibilidade", async () => {
    render(comCotacao(<ExtratoCobranca onFechar={() => undefined} extrato={montarExtrato(grande, [medidor], rede, 1_000n)} />, async () => { throw new Error("offline"); }));
    const doc = screen.getByRole("article");
    expect(await within(doc).findByText(/Equivalente em reais indisponível/)).toBeTruthy();
    expect(within(doc).getAllByText("0.02 ETH").length).toBeGreaterThan(0);
    expect(within(doc).queryByText(/≈ R\$/)).toBeNull();
  });

  it("tabela de cobranças mostra R$ como linha secundária, com aviso quando a cotação está desatualizada", async () => {
    render(comCotacao(<Cobrancas cobrancas={[grande]} chainId={31337} onPagar={() => undefined} onExtrato={() => undefined} pagando={false} carteira={null} />, async () => cotacao(20n * 60n)));
    const linha = screen.getAllByRole("row")[1];
    expect(within(linha).getByText("0.02 ETH")).toBeTruthy();
    const brl = await within(linha).findByText(/≈ R\$ 240,00/);
    expect(brl.textContent).toContain("cotação desatualizada (há 20 min)");
    expect(brl.getAttribute("title")).toMatch(/Cotação CoinGecko: R\$ 12\.000,00 por ETH, atualizada em .* \(desatualizada\)/);
  });
});

describe("Cobranças (cliente)", () => {
  it("oferece Segunda via (em aberto) ou Recibo (paga) e Pagar só para as em aberto da carteira", async () => {
    const usuario = userEvent.setup();
    const onPagar = vi.fn();
    const onExtrato = vi.fn();
    render(
      <Cobrancas
        cobrancas={[cobranca, { ...cobranca, id: 1n, paga: true, pagaEm: 5n }]}
        chainId={31337}
        onPagar={onPagar}
        onExtrato={onExtrato}
        pagando={false}
        carteira={{ endereco: CLIENTE, chainId: 31337 }}
      />
    );
    const linhas = screen.getAllByRole("row").slice(1);
    expect(within(linhas[0]).getByText("03/2026")).toBeTruthy();
    expect(within(linhas[0]).getByRole("button", { name: "Pagar" })).toBeTruthy();
    expect(within(linhas[1]).queryByRole("button", { name: "Pagar" })).toBeNull();
    expect(within(linhas[0]).getByRole("button", { name: "Segunda via" })).toBeTruthy();
    expect(within(linhas[1]).queryByRole("button", { name: "Segunda via" })).toBeNull();
    await usuario.click(within(linhas[1]).getByRole("button", { name: "Recibo" }));
    expect(onExtrato).toHaveBeenCalledWith(expect.objectContaining({ id: 1n }));
    expect(onPagar).not.toHaveBeenCalled();
  });

  it("cobrança cancelada aparece como Cancelada, sem Pagar, segunda via nem recibo", () => {
    render(<Cobrancas cobrancas={[{ ...cobranca, cancelada: true }]} chainId={31337} onPagar={() => undefined} onExtrato={() => undefined} pagando={false} carteira={{ endereco: CLIENTE, chainId: 31337 }} />);
    const linha = screen.getAllByRole("row")[1];
    expect(within(linha).getByText("Cancelada")).toBeTruthy();
    expect(within(linha).queryByRole("button")).toBeNull();
  });

  it("marca violação na lista e na segunda via quando a leitura final do período tem violação", () => {
    const comViolacao = { ...medidor, leituras: medidor.leituras.map((r, indice) => (indice === 2 ? { ...r, violacaoDetectada: true } : r)) };
    const anteriorA = { ...cobranca, id: 1n, indiceLeituraInicial: 0n, indiceLeituraFinal: 1n };
    render(<Cobrancas cobrancas={[cobranca, anteriorA]} chainId={31337} medidores={[comViolacao]} onPagar={() => undefined} onExtrato={() => undefined} pagando={false} carteira={null} />);
    const linhaCobranca = (id: string) => screen.getByText(id, { selector: "strong" }).closest("tr")!;
    expect(within(linhaCobranca("#2")).getByText("Violação")).toBeTruthy();
    expect(within(linhaCobranca("#1")).queryByText("Violação")).toBeNull();

    cleanup();
    render(<ExtratoCobranca onFechar={() => undefined} extrato={montarExtrato(cobranca, [comViolacao], rede, 1_000n)} />);
    expect(within(screen.getByRole("article")).getByText(/registrou violação/)).toBeTruthy();
    cleanup();
    render(<ExtratoCobranca onFechar={() => undefined} extrato={montarExtrato(cobranca, [medidor], rede, 1_000n)} />);
    expect(within(screen.getByRole("article")).queryByText(/registrou violação/)).toBeNull();
  });

  it("bloqueia Pagar durante transação pendente", () => {
    render(<Cobrancas cobrancas={[cobranca]} chainId={31337} onPagar={() => undefined} onExtrato={() => undefined} pagando carteira={{ endereco: CLIENTE, chainId: 31337 }} />);
    expect((screen.getByRole("button", { name: "Pagar" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Consumption (mensal)", () => {
  it("mostra o mês atual em kWh, gráfico por leitura e histórico com lacunas", () => {
    render(<Consumo medidores={[medidor]} agoraMs={Date.parse("2026-03-25T12:00:00-03:00")} />);
    // Março: base 10.130 (fev) → fechamento 10.650 = 520 Wh.
    expect(screen.getByText("0,520 kWh", { selector: ".ui-metrica-valor" })).toBeTruthy();
    // Fevereiro é completo (base em janeiro): 130 Wh → março 520 Wh.
    expect(screen.getByText("Comparação com o mês anterior").parentElement?.textContent).toContain("+0,390 kWh (+300,0%)");
    const graficos = screen.getAllByRole("img");
    // Série diária completa em texto (lista oculta ligada ao gráfico), não uma tabela alternativa.
    const diario = document.getElementById(graficos[0].getAttribute("aria-describedby")!)!;
    expect(within(diario).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringContaining("0,000 kWh"),
      expect.stringContaining("0,270 kWh"),
      expect.stringContaining("0,520 kWh")
    ]);
    expect(screen.queryByText("Ver dados em tabela")).toBeNull();
    // A tabela de histórico mensal continua visível, um mês por linha (jan a mar).
    const historico = screen.getByRole("table", { name: "Histórico mensal de consumo" });
    expect(within(historico).getAllByRole("row").slice(1).map((linha) => (linha as HTMLTableRowElement).cells[0].textContent)).toEqual(
      expect.arrayContaining(["março de 2026", "fevereiro de 2026", "janeiro de 2026"])
    );
    expect(graficos[1].getAttribute("aria-label")).toContain("jan de 26: 0,000 kWh");
    expect(graficos[1].getAttribute("aria-label")).toContain("mar de 26: 0,520 kWh");
    expect(screen.getAllByText("Parcial: sem leitura antes do início do mês").length).toBeGreaterThan(0);
  });

  it("mês atual sem leitura não inventa valor", () => {
    render(<Consumo medidores={[medidor]} agoraMs={Date.parse("2026-05-10T12:00:00-03:00")} />);
    expect(screen.getByText("Nenhuma leitura registrada neste mês até agora")).toBeTruthy();
    expect(screen.getAllByText("Sem leitura no mês").length).toBeGreaterThanOrEqual(2);
  });

  it("estados vazios explicativos", () => {
    const { rerender } = render(<Consumo medidores={[]} />);
    expect(screen.getByText("Nenhum medidor associado a esta carteira")).toBeTruthy();
    rerender(<Consumo medidores={[visaoMedidor([])]} />);
    expect(screen.getByText("Ainda não há leituras deste medidor")).toBeTruthy();
  });
});

describe("Início (cliente)", () => {
  const carteira = { endereco: CLIENTE, chainId: 31337 } as const;
  const aberto = (id: bigint, valorWei: bigint, vencimento: bigint): Cobranca => ({ ...cobranca, id, valorWei, vencimento });
  const renderizarInicio = (cobrancas: Cobranca[]) => render(
    <Inicio
      chainId={31337}
      contexto={{ conta: CLIENTE, medidores: [medidor], cobrancas, timestampChain: 0n }}
      onNavegar={() => undefined}
      onPagar={() => undefined}
      onExtrato={() => undefined}
      pagando={false}
      carteira={carteira}
    />
  );

  it("destaca a próxima cobrança (a de vencimento mais próximo) e mostra o total em aberto separado", () => {
    renderizarInicio([aberto(5n, 3_000n, 4_000_000_300n), aberto(3n, 1_000n, 4_000_000_100n), aberto(4n, 2_000n, 4_000_000_200n), { ...cobranca, id: 1n, paga: true, pagaEm: 5n }]);
    const proximo = screen.getByRole("region", { name: "Próxima cobrança" });
    expect(within(proximo).getByText(/Cobrança #3/)).toBeTruthy();
    expect(proximo.querySelector(".destaque-valor")?.textContent).toBe("1.000 wei");
    expect(within(proximo).getByText(/Total em aberto:/).textContent).toContain("6.000 wei em 3 cobranças");
    expect(within(proximo).getByText(/Período de/).textContent).toContain("10/02/2026");
  });

  it("cobrança cancelada não vira a próxima cobrança nem entra no total em aberto", () => {
    renderizarInicio([{ ...aberto(2n, 9_000n, 4_000_000_000n), cancelada: true }, aberto(3n, 1_000n, 4_000_000_100n)]);
    const proximo = screen.getByRole("region", { name: "Próxima cobrança" });
    expect(within(proximo).getByText(/Cobrança #3/)).toBeTruthy();
    expect(within(proximo).getByText("Esta é a única cobrança em aberto.")).toBeTruthy();
  });

  it("com uma única cobrança em aberto não apresenta um total duplicado", () => {
    renderizarInicio([aberto(3n, 1_000n, 4_000_000_100n)]);
    const proximo = screen.getByRole("region", { name: "Próxima cobrança" });
    expect(within(proximo).queryByText(/Total em aberto/)).toBeNull();
    expect(within(proximo).getByText("Esta é a única cobrança em aberto.")).toBeTruthy();
  });
});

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

describe("Cliente: filtros e exportação locais", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("cobranças: filtra por referência e exporta só as filtradas, sem pagar nada", async () => {
    const usuario = userEvent.setup();
    const lido = capturarCsv();
    const onPagar = vi.fn();
    const maisAntigo = { ...cobranca, id: 1n, inicioPeriodo: medidor.leituras[0].timestamp, fimPeriodo: medidor.leituras[1].timestamp, paga: true, pagaEm: 5n };
    render(<Cobrancas cobrancas={[cobranca, maisAntigo]} chainId={31337} onPagar={onPagar} onExtrato={vi.fn()} pagando={false} carteira={{ endereco: CLIENTE, chainId: 31337 }} />);
    await usuario.selectOptions(screen.getByLabelText("Referência"), "02/2026");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    await usuario.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const linhasTexto = await lido();
    expect(linhasTexto).toHaveLength(2);
    expect(linhasTexto[1].split(";").slice(0, 3)).toEqual(["1", "1", "02/2026"]);
    expect(onPagar).not.toHaveBeenCalled();
  });

  it("histórico mensal: exporta as mesmas linhas da tabela", async () => {
    const usuario = userEvent.setup();
    const lido = capturarCsv();
    render(<Consumo medidores={[medidor]} agoraMs={Date.parse("2026-03-25T12:00:00-03:00")} />);
    const linhas = within(screen.getByRole("table", { name: "Histórico mensal de consumo" })).getAllByRole("row").slice(1);
    await usuario.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const linhasTexto = await lido();
    expect(linhasTexto).toHaveLength(linhas.length + 1);
    expect(linhasTexto[1].split(";").slice(0, 2)).toEqual(["março de 2026", "0,52"]);
  });

  it("medidor: dados técnicos ficam em 'Detalhes técnicos', sem perder os códigos das leituras", () => {
    render(<MeusMedidores ocupado={false} medidores={[medidor]} agora={0n} onAceitarTransferencia={() => undefined} />);
    const detalhes = screen.getByText("Detalhes técnicos").closest("details")!;
    expect(detalhes.open).toBe(false);
    expect(within(detalhes).getByText("Nº da última leitura")).toBeTruthy();
    expect(within(detalhes).getAllByRole("row")).toHaveLength(medidor.leituras.length + 1);
  });
});
