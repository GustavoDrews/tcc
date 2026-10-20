// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Bill } from "@tcc/types/src/index";
import { QuoteProvider, fetchEthBrlQuote, formatEth } from "@tcc/ui";
import type { Address } from "viem";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { loadCustomerContext, type CustomerContext } from "../blockchain/registry";
import { BillStatement } from "../components/BillStatement";
import { Bills } from "../pages/Bills";
import { deployRegistry, rpc, type DeployedRegistry } from "../test/anvil";
import { startQuoteServer, restoreNodeAbortController, type QuoteFixture } from "../test/quoteServer";
import { buildStatement } from "./statement";

// Tarifa alta só neste cenário (10^14 wei/Wh) para o equivalente em R$ ser legível: 270 Wh → 0,027 ETH.
const TARIFF = 10n ** 14n;

await restoreNodeAbortController();

describe("Equivalente em R$ sobre uma cobrança real no Anvil, com provedor de cotação controlado", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;
  let customer: Address;
  let context: CustomerContext;
  let quote: QuoteFixture;

  const readBill = async (id: bigint) =>
    await publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "getBill", args: [id] }) as Bill;
  const chainState = async () => ({
    block: await publicClient.getBlockNumber(),
    nonce: await publicClient.getTransactionCount({ address: customer }),
    pending: Object.keys((await rpc<{ pending: Record<string, unknown> }>("txpool_content")).pending).length
  });
  const withQuote = (node: ReactNode) => (
    <QuoteProvider fetchQuote={() => fetchEthBrlQuote({ url: quote.url })} refreshMs={300}>{node}</QuoteProvider>
  );

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    customer = chain.accounts[1];
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    const meterId = await chain.registerMeter("QUOTE-1", { firmware: 1n, customer });
    const now = await chain.blockTimestamp();
    await chain.recordReading(meterId, now - 7_200n, 10_000n, 1n);
    await chain.recordReading(meterId, now - 3_600n, 10_270n, 2n);
    await chain.ownerWrite("setTariff", [TARIFF]);
    await chain.ownerWrite("createBill", [meterId, 0n, 1n, now + 86_400n]);
    context = await loadCustomerContext(publicClient, chain.config, customer);
    quote = await startQuoteServer(12_000);
  });

  afterEach(cleanup);
  afterAll(async () => {
    await quote?.close();
  });

  it("segunda via: ETH igual ao amountWei on-chain, R$ pela cotação da fixture; nova cotação muda só o R$", async () => {
    const [bill] = context.bills;
    const onChain = await readBill(bill.id);
    expect(onChain.amountWei).toBe(270n * TARIFF);
    const before = await chainState();
    const print = vi.fn();
    render(withQuote(
      <BillStatement onClose={() => undefined} print={print} statement={buildStatement(bill, context.meters, { registryAddress: chain.config.registryAddress, chainId: 31337 }, await chain.blockTimestamp())} />
    ));

    const doc = screen.getByRole("article", { name: `Segunda via da cobrança ${bill.id}` });
    expect(within(doc).getByText("Total a pagar (ETH)")).toBeTruthy();
    expect(within(doc).getAllByText(formatEth(onChain.amountWei)).length).toBeGreaterThan(0);
    expect(within(doc).getByText("Equivalente aproximado em reais (BRL)")).toBeTruthy();
    // 0,027 ETH × R$ 12.000,00 = R$ 324,00
    expect(await within(doc).findByText("≈ R$ 324,00")).toBeTruthy();
    expect(within(doc).getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH · fonte CoinGecko/)).toBeTruthy();

    quote.state.price = 13_000;
    quote.state.updatedAt = Math.floor(Date.now() / 1000);
    expect(await within(doc).findByText("≈ R$ 351,00", undefined, { timeout: 3_000 })).toBeTruthy();
    expect(within(doc).getAllByText(formatEth(onChain.amountWei)).length).toBeGreaterThan(0);
    expect(within(doc).getByText(new RegExp(`value=${onChain.amountWei}$`))).toBeTruthy();
    expect((await readBill(bill.id)).amountWei).toBe(onChain.amountWei);

    await userEvent.setup().click(screen.getByRole("button", { name: "Imprimir / Salvar PDF" }));
    expect(print).toHaveBeenCalledTimes(1);
    expect(await chainState()).toEqual(before);
    expect(await readBill(bill.id)).toEqual(onChain);

    // A consulta leva só o par ETH/BRL: nada da carteira ou da cobrança.
    expect(quote.requests.length).toBeGreaterThan(0);
    for (const url of quote.requests) {
      expect(new URL(url, "http://fixture").searchParams.toString()).toBe("ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full");
      expect(url.toLowerCase()).not.toContain(customer.slice(2).toLowerCase());
    }
  });

  it("provedor fora do ar (503): cobrança continua consultável com o valor em ETH", async () => {
    quote.state.status = 503;
    const fresh = await loadCustomerContext(publicClient, chain.config, customer);
    const [bill] = fresh.bills;
    render(withQuote(<Bills bills={fresh.bills} chainId={31337} onPay={() => undefined} onStatement={() => undefined} paying={false} wallet={{ address: customer, chainId: 31337 }} />));
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getByText(formatEth(bill.amountWei))).toBeTruthy();
    expect(await within(row).findByText("Equivalente em R$ indisponível")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Segunda via" })).toBeTruthy();
    expect((within(row).getByRole("button", { name: "Pagar" }) as HTMLButtonElement).disabled).toBe(false);

    quote.state.status = 200;
    quote.state.price = 12_000;
    quote.state.updatedAt = Math.floor(Date.now() / 1000);
    await waitFor(() => expect(within(row).getByText(/≈ R\$ 324,00/)).toBeTruthy(), { timeout: 3_000 });
  });
});
