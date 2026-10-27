// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bill, EnergyReading, Meter } from "@tcc/types/src/index";
import { parseEther, stringToHex } from "viem";
import { QuoteProvider, type EthBrlQuote } from "@tcc/ui";
import { buildStatement, paymentUri } from "../bills/statement";
import type { CustomerMeterView } from "../blockchain/registry";
import { Bills } from "../pages/Bills";
import { Consumption } from "../pages/Consumption";
import { Home } from "../pages/Home";
import { MyMeters } from "../pages/MyMeters";
import { BillStatement } from "./BillStatement";

afterEach(cleanup);

const CUSTOMER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const network = { registryAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3" as const, chainId: 31337 };

const sp = (iso: string) => BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));

function reading(index: number, iso: string, energyWh: bigint): EnergyReading {
  return { timestamp: sp(iso), voltageMv: 220000n, currentMa: 1000n, activePowerMw: 220000n, energyWh, powerFactor: 950, sequence: BigInt(index + 1), tamperDetected: false, dataHash: `0x${(index + 1).toString(16).padStart(64, "0")}` };
}

function meterView(readings: EnergyReading[], id = 1n): CustomerMeterView {
  return {
    meter: { id, deviceId: stringToHex(`DEMO-00${id}`, { size: 32 }), active: true, lastSequence: BigInt(readings.length), tamperDetected: false, firmwareVersion: 10000n } as Meter,
    readings,
    firmware: null,
    runningFirmwareVersion: 0n,
    runningFirmwareHash: `0x${"00".repeat(32)}`,
    runningFirmwareDivergent: false,
    runningFirmware: null,
    reportIntervalSeconds: 0n,
    firmwareProposal: { version: 0n, proposedAt: 0n, enforceableAt: 0n },
    proposedFirmware: null,
    intervalProposal: { intervalSeconds: 0n, proposedAt: 0n, exists: false },
    customerChange: { customer: "0x0000000000000000000000000000000000000000", proposedAt: 0n, effectiveAt: 0n }
  };
}

const meter = meterView([
  reading(0, "2026-01-10T10:00:00", 10_000n),
  reading(1, "2026-02-10T10:00:00", 10_130n),
  reading(2, "2026-03-05T10:00:00", 10_400n),
  reading(3, "2026-03-20T10:00:00", 10_650n)
]);

const bill: Bill = {
  id: 2n, meterId: 1n, customer: CUSTOMER, periodStart: meter.readings[1].timestamp, periodEnd: meter.readings[2].timestamp,
  startReadingIndex: 1n, endReadingIndex: 2n, consumptionWh: 270n, tariffWeiPerWh: 150n, amountWei: 40_500n,
  dueDate: 4_000_000_000n, paid: false, createdAt: 1n, paidAt: 0n, cancelled: false
};

describe("BillStatement (segunda via)", () => {
  it("exibe os dados reais da cobrança existente e imprime sem iniciar transação", async () => {
    const user = userEvent.setup();
    const request = vi.fn();
    window.ethereum = { request, on: vi.fn(), removeListener: vi.fn() } as never;
    const print = vi.fn();
    render(<BillStatement onClose={() => undefined} print={print} statement={buildStatement(bill, [meter], network, 1_000n)} />);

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
    const readings = within(doc).getByRole("table");
    expect(within(readings).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Leitura anterior", "Leitura atual", "Nº de dias", "Consumo"]);
    expect(within(readings).getByText("23")).toBeTruthy(); // 10/02 → 05/03
    expect(doc.textContent).not.toMatch(/Próxima leitura/i);
    expect(within(doc).getByText(/Leitura anterior · nº 1/)).toBeTruthy();
    expect(within(doc).getByText(/Leitura atual · nº 2/)).toBeTruthy();
    expect(within(doc).getByText(/conferido com as leituras registradas/)).toBeTruthy();
    expect(within(doc).getByText("Em aberto")).toBeTruthy();
    expect(within(doc).getByText(network.registryAddress)).toBeTruthy();
    expect(doc.textContent).toContain("não é boleto");
    expect(within(doc).getByText(`ethereum:${network.registryAddress}@31337/payBill?uint256=2&value=40500`)).toBeTruthy();
    expect(await within(doc).findByRole("img", { name: "QR code de pagamento" })).toBeTruthy();
    expect(doc.textContent).not.toMatch(/\bPIX\b/);

    await user.click(screen.getByRole("button", { name: "Imprimir / Salvar PDF" }));
    expect(print).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it("gera a URI EIP-681 com o valor exato da cobrança", () => {
    expect(paymentUri(buildStatement(bill, [meter], network, 1_000n)))
      .toBe("ethereum:0x5FbDB2315678afecb367f032d93F642f64180aa3@31337/payBill?uint256=2&value=40500");
  });

  it("gera recibo, sem QR, para cobrança paga", () => {
    const paid = buildStatement({ ...bill, paid: true, paidAt: 2_000n }, [meter], network, 3_000n);
    const hash = `0x${"ab".repeat(32)}` as const;
    const { rerender } = render(<BillStatement onClose={() => undefined} paymentTx={hash} statement={paid} />);
    const doc = screen.getByRole("article", { name: "Recibo da cobrança 2" });
    expect(within(doc).getByText("Valor pago (ETH)")).toBeTruthy();
    expect(within(doc).getByText(hash)).toBeTruthy();
    expect(within(doc).queryByRole("img")).toBeNull();
    expect(doc.textContent).not.toContain("Segunda via");
    rerender(<BillStatement onClose={() => undefined} statement={paid} />);
    expect(within(screen.getByRole("article")).getByText("Indisponível nesta consulta")).toBeTruthy();
  });

  it("indica status pago/vencido e campos indisponíveis", () => {
    const { rerender } = render(<BillStatement onClose={() => undefined} statement={buildStatement({ ...bill, paid: true, paidAt: 2_000n }, [meter], network, 1_000n)} />);
    expect(screen.getByText("Paga")).toBeTruthy();
    expect(screen.getByText(/Paga em/)).toBeTruthy();
    rerender(<BillStatement onClose={() => undefined} statement={buildStatement({ ...bill, dueDate: 10n }, [], network, 1_000n)} />);
    expect(screen.getByText("Vencida")).toBeTruthy();
    expect(screen.getAllByText("Indisponível nesta consulta")).toHaveLength(2);
    expect(screen.getByText(/leituras do período indisponíveis/)).toBeTruthy();
  });
});

describe("Equivalente em R$ (cotação informativa)", () => {
  const nowS = () => BigInt(Math.floor(Date.now() / 1000));
  const quote = (ageS = 60n): EthBrlQuote => ({ priceBrlE8: 12_000n * 10n ** 8n, sourceUpdatedAt: nowS() - ageS, fetchedAt: nowS(), source: "CoinGecko" });
  const big = { ...bill, amountWei: parseEther("0.02") };
  const withQuote = (node: ReactNode, fetchQuote: () => Promise<EthBrlQuote>) => <QuoteProvider fetchQuote={fetchQuote}>{node}</QuoteProvider>;

  it("segunda via mostra o valor devido em ETH e o equivalente aproximado em R$ com cotação e horário", async () => {
    const fetchQuote = vi.fn(async () => quote());
    render(withQuote(<BillStatement onClose={() => undefined} statement={buildStatement(big, [meter], network, 1_000n)} />, fetchQuote));
    const doc = screen.getByRole("article", { name: "Segunda via da cobrança 2" });
    expect(within(doc).getByText("Total a pagar (ETH)")).toBeTruthy();
    expect(within(doc).getAllByText("0.02 ETH").length).toBeGreaterThan(0);
    expect(await within(doc).findByText("≈ R$ 240,00")).toBeTruthy();
    expect(within(doc).getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH · fonte CoinGecko · atualizada em/)).toBeTruthy();
    expect(within(doc).getByText(/não altera o valor devido em ETH/)).toBeTruthy();
    expect(within(doc).getByText(/value=20000000000000000/)).toBeTruthy();
    expect(fetchQuote).toHaveBeenCalledTimes(1);
  });

  it("sem cotação a segunda via continua com o valor em ETH e avisa a indisponibilidade", async () => {
    render(withQuote(<BillStatement onClose={() => undefined} statement={buildStatement(big, [meter], network, 1_000n)} />, async () => { throw new Error("offline"); }));
    const doc = screen.getByRole("article");
    expect(await within(doc).findByText(/Equivalente em reais indisponível/)).toBeTruthy();
    expect(within(doc).getAllByText("0.02 ETH").length).toBeGreaterThan(0);
    expect(within(doc).queryByText(/≈ R\$/)).toBeNull();
  });

  it("tabela de cobranças mostra R$ como linha secundária, com aviso quando a cotação está desatualizada", async () => {
    render(withQuote(<Bills bills={[big]} chainId={31337} onPay={() => undefined} onStatement={() => undefined} paying={false} wallet={null} />, async () => quote(20n * 60n)));
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getByText("0.02 ETH")).toBeTruthy();
    const brl = await within(row).findByText(/≈ R\$ 240,00/);
    expect(brl.textContent).toContain("cotação desatualizada (há 20 min)");
    expect(brl.getAttribute("title")).toMatch(/Cotação CoinGecko: R\$ 12\.000,00 por ETH, atualizada em .* \(desatualizada\)/);
  });
});

describe("Bills (cliente)", () => {
  it("oferece Segunda via (em aberto) ou Recibo (paga) e Pagar só para as em aberto da carteira", async () => {
    const user = userEvent.setup();
    const onPay = vi.fn();
    const onStatement = vi.fn();
    render(
      <Bills
        bills={[bill, { ...bill, id: 1n, paid: true, paidAt: 5n }]}
        chainId={31337}
        onPay={onPay}
        onStatement={onStatement}
        paying={false}
        wallet={{ address: CUSTOMER, chainId: 31337 }}
      />
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("03/2026")).toBeTruthy();
    expect(within(rows[0]).getByRole("button", { name: "Pagar" })).toBeTruthy();
    expect(within(rows[1]).queryByRole("button", { name: "Pagar" })).toBeNull();
    expect(within(rows[0]).getByRole("button", { name: "Segunda via" })).toBeTruthy();
    expect(within(rows[1]).queryByRole("button", { name: "Segunda via" })).toBeNull();
    await user.click(within(rows[1]).getByRole("button", { name: "Recibo" }));
    expect(onStatement).toHaveBeenCalledWith(expect.objectContaining({ id: 1n }));
    expect(onPay).not.toHaveBeenCalled();
  });

  it("cobrança cancelada aparece como Cancelada, sem Pagar, segunda via nem recibo", () => {
    render(<Bills bills={[{ ...bill, cancelled: true }]} chainId={31337} onPay={() => undefined} onStatement={() => undefined} paying={false} wallet={{ address: CUSTOMER, chainId: 31337 }} />);
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getByText("Cancelada")).toBeTruthy();
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("marca violação na lista e na segunda via quando a leitura final do período tem tamper", () => {
    const tampered = { ...meter, readings: meter.readings.map((r, index) => (index === 2 ? { ...r, tamperDetected: true } : r)) };
    const earlier = { ...bill, id: 1n, startReadingIndex: 0n, endReadingIndex: 1n };
    render(<Bills bills={[bill, earlier]} chainId={31337} meters={[tampered]} onPay={() => undefined} onStatement={() => undefined} paying={false} wallet={null} />);
    const billRow = (id: string) => screen.getByText(id, { selector: "strong" }).closest("tr")!;
    expect(within(billRow("#2")).getByText("Violação")).toBeTruthy();
    expect(within(billRow("#1")).queryByText("Violação")).toBeNull();

    cleanup();
    render(<BillStatement onClose={() => undefined} statement={buildStatement(bill, [tampered], network, 1_000n)} />);
    expect(within(screen.getByRole("article")).getByText(/registrou violação/)).toBeTruthy();
    cleanup();
    render(<BillStatement onClose={() => undefined} statement={buildStatement(bill, [meter], network, 1_000n)} />);
    expect(within(screen.getByRole("article")).queryByText(/registrou violação/)).toBeNull();
  });

  it("bloqueia Pagar durante transação pendente", () => {
    render(<Bills bills={[bill]} chainId={31337} onPay={() => undefined} onStatement={() => undefined} paying wallet={{ address: CUSTOMER, chainId: 31337 }} />);
    expect((screen.getByRole("button", { name: "Pagar" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Consumption (mensal)", () => {
  it("mostra o mês atual em kWh, gráfico por leitura e histórico com lacunas", () => {
    render(<Consumption meters={[meter]} nowMs={Date.parse("2026-03-25T12:00:00-03:00")} />);
    // Março: base 10.130 (fev) → fechamento 10.650 = 520 Wh.
    expect(screen.getByText("0,520 kWh", { selector: ".ui-metric-value" })).toBeTruthy();
    // Fevereiro é completo (base em janeiro): 130 Wh → março 520 Wh.
    expect(screen.getByText("Comparação com o mês anterior").parentElement?.textContent).toContain("+0,390 kWh (+300,0%)");
    const charts = screen.getAllByRole("img");
    // Série diária completa em texto (lista oculta ligada ao gráfico), não uma tabela alternativa.
    const daily = document.getElementById(charts[0].getAttribute("aria-describedby")!)!;
    expect(within(daily).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringContaining("0,000 kWh"),
      expect.stringContaining("0,270 kWh"),
      expect.stringContaining("0,520 kWh")
    ]);
    expect(screen.queryByText("Ver dados em tabela")).toBeNull();
    // A tabela de histórico mensal continua visível, um mês por linha (jan a mar).
    const history = screen.getByRole("table", { name: "Histórico mensal de consumo" });
    expect(within(history).getAllByRole("row").slice(1).map((row) => (row as HTMLTableRowElement).cells[0].textContent)).toEqual(
      expect.arrayContaining(["março de 2026", "fevereiro de 2026", "janeiro de 2026"])
    );
    expect(charts[1].getAttribute("aria-label")).toContain("jan de 26: 0,000 kWh");
    expect(charts[1].getAttribute("aria-label")).toContain("mar de 26: 0,520 kWh");
    expect(screen.getAllByText("Parcial: sem leitura antes do início do mês").length).toBeGreaterThan(0);
  });

  it("mês atual sem leitura não inventa valor", () => {
    render(<Consumption meters={[meter]} nowMs={Date.parse("2026-05-10T12:00:00-03:00")} />);
    expect(screen.getByText("Nenhuma leitura registrada neste mês até agora")).toBeTruthy();
    expect(screen.getAllByText("Sem leitura no mês").length).toBeGreaterThanOrEqual(2);
  });

  it("estados vazios explicativos", () => {
    const { rerender } = render(<Consumption meters={[]} />);
    expect(screen.getByText("Nenhum medidor associado a esta carteira")).toBeTruthy();
    rerender(<Consumption meters={[meterView([])]} />);
    expect(screen.getByText("Ainda não há leituras deste medidor")).toBeTruthy();
  });
});

describe("Início (cliente)", () => {
  const wallet = { address: CUSTOMER, chainId: 31337 } as const;
  const open = (id: bigint, amountWei: bigint, dueDate: bigint): Bill => ({ ...bill, id, amountWei, dueDate });
  const renderHome = (bills: Bill[]) => render(
    <Home
      chainId={31337}
      context={{ account: CUSTOMER, meters: [meter], bills, chainTimestamp: 0n }}
      onNavigate={() => undefined}
      onPay={() => undefined}
      onStatement={() => undefined}
      paying={false}
      wallet={wallet}
    />
  );

  it("destaca a próxima cobrança (a de vencimento mais próximo) e mostra o total em aberto separado", () => {
    renderHome([open(5n, 3_000n, 4_000_000_300n), open(3n, 1_000n, 4_000_000_100n), open(4n, 2_000n, 4_000_000_200n), { ...bill, id: 1n, paid: true, paidAt: 5n }]);
    const next = screen.getByRole("region", { name: "Próxima cobrança" });
    expect(within(next).getByText(/Cobrança #3/)).toBeTruthy();
    expect(next.querySelector(".hero-value")?.textContent).toBe("1.000 wei");
    expect(within(next).getByText(/Total em aberto:/).textContent).toContain("6.000 wei em 3 cobranças");
    expect(within(next).getByText(/Período de/).textContent).toContain("10/02/2026");
  });

  it("cobrança cancelada não vira a próxima cobrança nem entra no total em aberto", () => {
    renderHome([{ ...open(2n, 9_000n, 4_000_000_000n), cancelled: true }, open(3n, 1_000n, 4_000_000_100n)]);
    const next = screen.getByRole("region", { name: "Próxima cobrança" });
    expect(within(next).getByText(/Cobrança #3/)).toBeTruthy();
    expect(within(next).getByText("Esta é a única cobrança em aberto.")).toBeTruthy();
  });

  it("com uma única cobrança em aberto não apresenta um total duplicado", () => {
    renderHome([open(3n, 1_000n, 4_000_000_100n)]);
    const next = screen.getByRole("region", { name: "Próxima cobrança" });
    expect(within(next).queryByText(/Total em aberto/)).toBeNull();
    expect(within(next).getByText("Esta é a única cobrança em aberto.")).toBeTruthy();
  });
});

function captureCsv() {
  const blobs: Blob[] = [];
  Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:csv"; }, revokeObjectURL: () => undefined });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  return () => new Promise<string[]>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).trim().split("\r\n"));
    reader.readAsText(blobs.at(-1)!);
  });
}

describe("Cliente: filtros e exportação locais", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("cobranças: filtra por referência e exporta só as filtradas, sem pagar nada", async () => {
    const user = userEvent.setup();
    const read = captureCsv();
    const onPay = vi.fn();
    const older = { ...bill, id: 1n, periodStart: meter.readings[0].timestamp, periodEnd: meter.readings[1].timestamp, paid: true, paidAt: 5n };
    render(<Bills bills={[bill, older]} chainId={31337} onPay={onPay} onStatement={vi.fn()} paying={false} wallet={{ address: CUSTOMER, chainId: 31337 }} />);
    await user.selectOptions(screen.getByLabelText("Referência"), "02/2026");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const lines = await read();
    expect(lines).toHaveLength(2);
    expect(lines[1].split(";").slice(0, 3)).toEqual(["1", "1", "02/2026"]);
    expect(onPay).not.toHaveBeenCalled();
  });

  it("histórico mensal: exporta as mesmas linhas da tabela", async () => {
    const user = userEvent.setup();
    const read = captureCsv();
    render(<Consumption meters={[meter]} nowMs={Date.parse("2026-03-25T12:00:00-03:00")} />);
    const rows = within(screen.getByRole("table", { name: "Histórico mensal de consumo" })).getAllByRole("row").slice(1);
    await user.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    const lines = await read();
    expect(lines).toHaveLength(rows.length + 1);
    expect(lines[1].split(";").slice(0, 2)).toEqual(["março de 2026", "0,52"]);
  });

  it("medidor: dados técnicos ficam em 'Detalhes técnicos', sem perder os códigos das leituras", () => {
    render(<MyMeters meters={[meter]} />);
    const details = screen.getByText("Detalhes técnicos").closest("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByText("Nº da última leitura")).toBeTruthy();
    expect(within(details).getAllByRole("row")).toHaveLength(meter.readings.length + 1);
  });
});
