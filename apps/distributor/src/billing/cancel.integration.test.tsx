// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createWalletClient, custom, decodeEventLog } from "viem";
import { anvil } from "viem/chains";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Bill } from "@tcc/types/src/index";
import type { AdminActions } from "../App";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { classifyFailure, contractErrorName } from "../blockchain/errors";
import { findReceipt, loadRegistrySnapshot, readMeterState, submitRegistryWrite } from "../blockchain/registry";
import { Bills } from "../pages/Bills";
import { createAnvilProvider, deployRegistry, type DeployedRegistry } from "../test/anvil";
import { restoreNodeAbortController } from "../test/quoteServer";
import { planNextBill } from "./batch";

const TARIFF = 1_000n;

await restoreNodeAbortController();

describe("Distribuidora: cancelamento de cobrança no Anvil", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;
  let actions: AdminActions;
  let meterId: bigint;
  let customer: `0x${string}`;
  let dueDate: bigint;

  const getBill = async (billId: bigint) => await publicClient.readContract({
    address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "getBill", args: [billId]
  }) as Bill;
  const ownerSubmit = (action: Parameters<AdminActions["submit"]>[0]) =>
    submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), action);

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    customer = chain.accounts[1];
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    await chain.ownerWrite("setTariff", [TARIFF]);
    meterId = await chain.registerMeter("CANCEL-1", { firmware: 1n, customer });
    const now = await chain.blockTimestamp();
    await chain.recordReading(meterId, now - 7_200n, 1_000n, 1n);
    await chain.recordReading(meterId, now - 3_600n, 1_100n, 2n);
    await chain.recordReading(meterId, now - 1_800n, 1_250n, 3n);
    dueDate = now + 86_400n;
    actions = {
      submit: (action, onPhase) => submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), action, onPhase),
      findReceipt: (hash) => findReceipt(publicClient, hash),
      readMeterState: (id) => readMeterState(publicClient, chain.config, id),
      refresh: () => loadRegistrySnapshot(publicClient, chain.config),
      setOperationRunning: () => undefined
    };
  });

  afterEach(() => cleanup());

  it("owner cancela, cancelada não é paga e o mesmo intervalo é refaturado com nova cobrança", async () => {
    await ownerSubmit({ functionName: "createBill", args: [meterId, 0n, 2n, dueDate] });
    const [wrong] = (await loadRegistrySnapshot(publicClient, chain.config)).bills;
    expect(wrong).toMatchObject({ startReadingIndex: 0n, endReadingIndex: 2n, consumptionWh: 250n, cancelled: false });

    // Intervalo reservado: nem o mesmo período nem um sobreposto são aceitos.
    await expect(ownerSubmit({ functionName: "createBill", args: [meterId, 1n, 2n, dueDate] })).rejects.toSatisfy(
      (error) => classifyFailure(error).message === "Este período de leituras já foi cobrado.");

    // Conta sem permissão: o contrato rejeita (a UI não é a autorização).
    const notOwner = await submitRegistryWrite(publicClient, chain.config, customer, createAnvilProvider(), {
      functionName: "cancelBill", args: [wrong.id, "tentativa do cliente"]
    }).catch((error: unknown) => error);
    expect(classifyFailure(notOwner).message).toBe("A carteira conectada não tem permissão de administrador.");
    expect((await getBill(wrong.id)).cancelled).toBe(false);

    const { receipt } = await ownerSubmit({ functionName: "cancelBill", args: [wrong.id, "Tarifa errada"] });
    const event = receipt.logs
      .map((log) => { try { return decodeEventLog({ abi: energyRegistryAbi, data: log.data, topics: log.topics }); } catch { return null; } })
      .find((decoded) => decoded?.eventName === "BillCancelled");
    expect(event?.args).toMatchObject({
      billId: wrong.id, meterId, customer, amountWei: 250n * TARIFF, startReadingIndex: 0n, endReadingIndex: 2n, reason: "Tarifa errada"
    });
    const cancelled = await getBill(wrong.id);
    expect(cancelled).toMatchObject({ ...wrong, cancelled: true });

    // Pagar a cancelada direto no contrato, como o cliente faria pela carteira: rejeitado sem mover ETH.
    const payment = await publicClient.simulateContract({
      address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "payBill", args: [wrong.id], value: wrong.amountWei, account: customer
    }).catch((error: unknown) => error);
    expect(contractErrorName(payment)).toBe("BillAlreadyCancelled");

    // Cancelar de novo também é rejeitado.
    await expect(ownerSubmit({ functionName: "cancelBill", args: [wrong.id, "de novo"] })).rejects.toSatisfy(
      (error) => classifyFailure(error).message === "A cobrança já está cancelada.");

    // O planejador volta a sugerir o mesmo intervalo e o contrato aceita a cobrança corrigida.
    await ownerSubmit({ functionName: "setTariff", args: [TARIFF * 2n] });
    const snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const plan = planNextBill(snapshot.meters[0], snapshot.bills, snapshot.tariffWeiPerWh);
    expect(plan).toMatchObject({ eligible: true, startIndex: 0n, endIndex: 2n });
    await ownerSubmit({ functionName: "createBill", args: [meterId, plan.startIndex, plan.endIndex, dueDate] });

    const after = await loadRegistrySnapshot(publicClient, chain.config);
    expect(after.bills).toHaveLength(2);
    const [old, corrected] = after.bills;
    expect(old).toMatchObject({ id: wrong.id, cancelled: true, tariffWeiPerWh: TARIFF });
    expect(corrected).toMatchObject({ cancelled: false, paid: false, startReadingIndex: 0n, endReadingIndex: 2n, amountWei: 250n * TARIFF * 2n });
    expect(corrected.id).not.toBe(old.id);
    // A nova cobrança volta a reservar o intervalo.
    await expect(ownerSubmit({ functionName: "createBill", args: [meterId, 0n, 2n, dueDate] })).rejects.toBeTruthy();
  });

  it("cobrança paga não pode ser cancelada", async () => {
    const before = await loadRegistrySnapshot(publicClient, chain.config);
    const open = before.bills.find((bill) => !bill.cancelled && !bill.paid)!;
    const walletClient = createWalletClient({ account: customer, chain: anvil, transport: custom(createAnvilProvider()) });
    const hash = await walletClient.writeContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "payBill", args: [open.id], value: open.amountWei });
    await publicClient.waitForTransactionReceipt({ hash });
    await expect(ownerSubmit({ functionName: "cancelBill", args: [open.id, "tarde demais"] })).rejects.toSatisfy(
      (error) => classifyFailure(error).message === "A cobrança já foi paga e não pode ser cancelada (não há estorno).");
    expect(await getBill(open.id)).toMatchObject({ paid: true, cancelled: false });
  });

  it("pela tela de cobranças: confirma com motivo e a cobrança aparece cancelada após a transação", async () => {
    await chain.recordReading(meterId, await chain.blockTimestamp(), 1_400n, 4n);
    await ownerSubmit({ functionName: "createBill", args: [meterId, 2n, 3n, dueDate] });
    let snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const target = snapshot.bills.at(-1)!;
    const user = userEvent.setup();
    const onCancelBill = vi.fn(async (billId: bigint, reason: string) => {
      await actions.submit({ functionName: "cancelBill", args: [billId, reason] }, () => undefined);
    });
    const view = render(<Bills actions={actions} bills={snapshot.bills} disabled={false} meters={snapshot.meters} onCancelBill={(id, reason) => void onCancelBill(id, reason)} onCreateBill={vi.fn()} onSetTariff={vi.fn()} snapshot={snapshot} tariffWeiPerWh={snapshot.tariffWeiPerWh} />);

    await user.click(screen.getByRole("button", { name: `Cancelar cobrança #${target.id}` }));
    await user.type(within(screen.getByRole("dialog")).getByLabelText(/Motivo/), "Leitura de teste");
    await user.click(screen.getByRole("button", { name: "Confirmar cancelamento" }));
    await waitFor(() => expect(onCancelBill).toHaveBeenCalledWith(target.id, "Leitura de teste"));
    await onCancelBill.mock.results[0].value;

    snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    view.rerender(<Bills actions={actions} bills={snapshot.bills} disabled={false} meters={snapshot.meters} onCancelBill={vi.fn()} onCreateBill={vi.fn()} onSetTariff={vi.fn()} snapshot={snapshot} tariffWeiPerWh={snapshot.tariffWeiPerWh} />);
    const row = screen.getAllByRole("row").find((entry) => within(entry).queryAllByRole("cell")[0]?.textContent === `#${target.id}`)!;
    expect(within(row).getByText("Cancelada")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull();
  });
});
