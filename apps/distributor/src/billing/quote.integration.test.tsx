// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Bill } from "@tcc/types/src/index";
import { QuoteProvider, fetchEthBrlQuote, formatEth } from "@tcc/ui";
import type { AdminActions } from "../App";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { findReceipt, loadRegistrySnapshot, readMeterState, submitRegistryWrite } from "../blockchain/registry";
import { BatchBilling } from "../components/BatchBilling";
import { Bills } from "../pages/Bills";
import { createAnvilProvider, deployRegistry, type DeployedRegistry } from "../test/anvil";
import { restoreNodeAbortController, startQuoteServer, type QuoteFixture } from "../test/quoteServer";

// Tarifa alta só neste cenário (10^14 wei/Wh) para o equivalente em R$ ser legível.
const TARIFF = 10n ** 14n;

await restoreNodeAbortController();

describe("Distribuidora: equivalente em R$ sobre cobranças reais no Anvil, com provedor de cotação controlado", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;
  let quote: QuoteFixture;
  let actions: AdminActions;

  const read = (functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName, args });
  const withQuote = (node: ReactNode) => (
    <QuoteProvider fetchQuote={() => fetchEthBrlQuote({ url: quote.url })} refreshMs={300}>{node}</QuoteProvider>
  );

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    await chain.ownerWrite("setTariff", [TARIFF]);
    const customer = chain.accounts[1];
    const billed = await chain.registerMeter("QUOTE-D1", { firmware: 1n, customer });
    const pending = await chain.registerMeter("QUOTE-D2", { firmware: 1n, customer });
    const now = await chain.blockTimestamp();
    await chain.recordReading(billed, now - 7_200n, 1_000n, 1n);
    await chain.recordReading(billed, now - 3_600n, 1_100n, 2n);
    await chain.recordReading(pending, now - 7_200n, 5_000n, 1n);
    await chain.recordReading(pending, now - 3_600n, 5_200n, 2n);
    await chain.ownerWrite("createBill", [billed, 0n, 1n, now + 86_400n]); // 100 Wh → 0,01 ETH
    quote = await startQuoteServer(12_000);
    actions = {
      submit: (action, onPhase) => submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), action, onPhase),
      findReceipt: (hash) => findReceipt(publicClient, hash),
      readMeterState: (meterId) => readMeterState(publicClient, chain.config, meterId),
      refresh: () => loadRegistrySnapshot(publicClient, chain.config),
      setOperationRunning: () => undefined
    };
  });

  afterEach(() => {
    cleanup();
    quote.state.status = 200;
    quote.state.price = 12_000;
    quote.state.updatedAt = Math.floor(Date.now() / 1000);
  });
  afterAll(async () => { await quote?.close(); });

  it("tabela de cobranças: valor original em ETH e conversão correta; nova cotação não altera amountWei nem a chain", async () => {
    const snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const [bill] = snapshot.bills;
    const before = { block: await publicClient.getBlockNumber(), bill: await read("getBill", [bill.id]) as Bill };
    expect(before.bill.amountWei).toBe(100n * TARIFF);
    render(withQuote(
      <Bills actions={actions} bills={snapshot.bills} disabled={false} meters={snapshot.meters} onCreateBill={vi.fn()} onCancelBill={vi.fn()} onSetTariff={vi.fn()} snapshot={snapshot} tariffWeiPerWh={snapshot.tariffWeiPerWh} />
    ));
    const row = screen.getByRole("row", { name: new RegExp(`#${bill.id}`) });
    expect(within(row).getByText(formatEth(before.bill.amountWei))).toBeTruthy();
    expect(await within(row).findByText(/≈ R\$ 120,00/)).toBeTruthy(); // 0,01 ETH × R$ 12.000

    quote.state.price = 13_000;
    quote.state.updatedAt = Math.floor(Date.now() / 1000);
    await waitFor(() => expect(within(row).getByText(/≈ R\$ 130,00/)).toBeTruthy(), { timeout: 3_000 });
    expect(within(row).getByText(formatEth(before.bill.amountWei))).toBeTruthy();
    expect(await read("getBill", [bill.id])).toEqual(before.bill);
    expect(await publicClient.getBlockNumber()).toBe(before.block);
  });

  it("prévia do lote: total em ETH e equivalente em R$; com o provedor fora do ar o lote cria a cobrança real", async () => {
    const user = userEvent.setup();
    const snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const view = render(withQuote(<BatchBilling actions={actions} disabled={false} onClose={() => undefined} open snapshot={snapshot} />));
    await user.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    await user.click(screen.getByRole("button", { name: /Revisar 1/ }));
    const total = screen.getByText("Total estimado").closest("tr")!;
    expect(within(total).getByText("0.02 ETH")).toBeTruthy(); // 200 Wh × 10^14 wei/Wh
    expect(await within(total).findByText(/≈ R\$ 240,00/)).toBeTruthy();
    expect(screen.getByText(/cotação de referência disponível no momento desta visualização/)).toBeTruthy();
    view.unmount();

    quote.state.status = 503;
    render(withQuote(<BatchBilling actions={actions} disabled={false} onClose={() => undefined} open snapshot={snapshot} />));
    await user.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    await user.click(screen.getByRole("button", { name: /Revisar 1/ }));
    expect(await screen.findByText(/Equivalente em reais indisponível/)).toBeTruthy();
    expect(within(screen.getByText("Total estimado").closest("tr")!).getByText("0.02 ETH")).toBeTruthy();

    const nextBillId = await read("nextBillId") as bigint;
    await user.click(screen.getByRole("button", { name: "Confirmar e gerar 1 cobrança(s)" }));
    await screen.findByText(`Criada #${nextBillId}`, undefined, { timeout: 15_000 });
    // O valor vem do contrato (consumo × tarifa), nunca da cotação.
    expect((await read("getBill", [nextBillId]) as Bill).amountWei).toBe(200n * TARIFF);
  });
});
