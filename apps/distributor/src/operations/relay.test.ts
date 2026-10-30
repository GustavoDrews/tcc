import { describe, expect, it, vi } from "vitest";
import { stringToHex, type Address } from "viem";
import { ApiError, type ApiClient } from "../auth/api";
import { TransactionOutcomeUnknownError, TransactionRevertedError } from "../blockchain/errors";
import type { RegistryWrite, WritePhase } from "../blockchain/registry";
import { HASH, CUSTOMER, receipt } from "../test/fixtures";
import { isGovernanceWrite, relayWrite, requestFor, type RelayedWrite } from "./relay";

const text = (value: string) => stringToHex(value, { size: 32 });
const OTHER: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const operation = (state: string, txHash: string | null = HASH(5)) => ({ id: "op-1", state, txHash });

function setup(replies: Array<unknown | Error>, waitForReceipt: () => unknown = async () => receipt([])) {
  const request = vi.fn();
  for (const reply of replies) {
    if (reply instanceof Error) request.mockRejectedValueOnce(reply);
    else request.mockResolvedValueOnce({ status: 201, data: reply });
  }
  const publicClient = { waitForTransactionReceipt: vi.fn(waitForReceipt) };
  const phases: WritePhase[] = [];
  const keys = new Map<string, string>();
  const deps = { api: { request } as unknown as ApiClient, publicClient: publicClient as never, keys };
  const action: RelayedWrite = { functionName: "activateMeter", args: [4n] };
  return { request, publicClient, phases, keys, run: (write: RelayedWrite = action) => relayWrite(deps, write, (phase) => phases.push(phase)) };
}

describe("tradução das escritas para a API", () => {
  const cases: Array<[RelayedWrite, string, string, unknown]> = [
    [{ functionName: "registerMeter", args: [text("ESP32-001"), text("lumen-001"), 10_500n] }, "POST", "/v1/meters", { deviceId: "ESP32-001", deviceIdentity: "lumen-001", firmwareVersion: 10_500 }],
    [{ functionName: "setMeterCustomer", args: [3n, CUSTOMER] }, "PUT", "/v1/meters/3/customer", { customer: CUSTOMER }],
    [{ functionName: "proposeMeterCustomer", args: [3n, CUSTOMER] }, "POST", "/v1/meters/3/customer-change", { customer: CUSTOMER }],
    [{ functionName: "applyMeterCustomerChange", args: [3n] }, "POST", "/v1/meters/3/customer-change/apply", undefined],
    [{ functionName: "cancelMeterCustomerChange", args: [3n] }, "DELETE", "/v1/meters/3/customer-change", undefined],
    [{ functionName: "activateMeter", args: [3n] }, "POST", "/v1/meters/3/activate", undefined],
    [{ functionName: "deactivateMeter", args: [3n] }, "POST", "/v1/meters/3/deactivate", undefined],
    [{ functionName: "setMeterFirmwareVersion", args: [3n, 10_600n] }, "PUT", "/v1/meters/3/firmware-version", { firmwareVersion: 10_600 }],
    [{ functionName: "clearTamper", args: [3n, "OS 123"] }, "POST", "/v1/meters/3/tamper/clear", { reason: "OS 123" }],
    [{ functionName: "createBill", args: [3n, 0n, 2n, 1_900_000_000n] }, "POST", "/v1/bills", { meterId: 3, startReadingIndex: 0, endReadingIndex: 2, dueDate: 1_900_000_000 }],
    [{ functionName: "cancelBill", args: [9n, "Cobrança duplicada"] }, "POST", "/v1/bills/9/cancel", { reason: "Cobrança duplicada" }]
  ];

  for (const [action, method, path, body] of cases) {
    it(`${action.functionName} → ${method} ${path}`, () => {
      expect(requestFor(action)).toEqual({ method, path, ...(body === undefined ? {} : { body }) });
    });
  }

  it("cobre todas as funções do registro, exceto as de governança do owner", () => {
    const relayed = new Set(cases.map(([action]) => action.functionName));
    const governance: RegistryWrite["functionName"][] = ["setTariff", "authorizeOperator", "revokeOperator"];
    expect(governance.every((name) => isGovernanceWrite({ functionName: name, args: [1n] } as RegistryWrite))).toBe(true);
    expect([...relayed].every((name) => !governance.includes(name))).toBe(true);
    expect(relayed.size).toBe(11);
  });

  it("recusa valor fora do intervalo seguro em vez de arredondar", () => {
    expect(() => requestFor({ functionName: "activateMeter", args: [2n ** 60n] })).toThrow(/fora do intervalo/);
  });
});

describe("relayWrite", () => {
  it("operação confirmada: informa as fases e devolve o receipt conferido no RPC público", async () => {
    const t = setup([operation("confirmed")]);
    const result = await t.run();
    expect(result.hash).toBe(HASH(5));
    expect(t.phases.map((phase) => phase.phase)).toEqual(["preparing", "submitted", "confirming"]);
    expect(t.publicClient.waitForTransactionReceipt).toHaveBeenCalledWith({ hash: HASH(5), timeout: 15_000 });
    expect(t.request.mock.calls[0][2].idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
  });

  it("falha de rede mantém a chave: o mesmo pedido repetido não vira outra transação", async () => {
    const t = setup([new ApiError(0, "network_error", "sem rede"), operation("confirmed")]);
    await expect(t.run()).rejects.toMatchObject({ code: "network_error" });
    await t.run();
    const [first, second] = t.request.mock.calls.map((call) => call[2].idempotencyKey);
    expect(second).toBe(first);
    expect(t.keys.size).toBe(0); // confirmada: a chave é liberada
  });

  it("resposta definitiva da API libera a chave: repetir depois é um pedido novo", async () => {
    const t = setup([new ApiError(409, "contract_reverted", "recusada", { contractError: "InvalidMeter" }), operation("confirmed")]);
    await expect(t.run()).rejects.toMatchObject({ contractError: "InvalidMeter" });
    expect(t.keys.size).toBe(0);
    await t.run();
    const [first, second] = t.request.mock.calls.map((call) => call[2].idempotencyKey);
    expect(second).not.toBe(first);
  });

  it("pedidos diferentes não compartilham chave", async () => {
    const t = setup([new ApiError(503, "chain_unavailable", "fora"), new ApiError(503, "chain_unavailable", "fora")]);
    await expect(t.run({ functionName: "activateMeter", args: [1n] })).rejects.toBeInstanceOf(ApiError);
    await expect(t.run({ functionName: "activateMeter", args: [2n] })).rejects.toBeInstanceOf(ApiError);
    expect(new Set(t.keys.values()).size).toBe(2);
  });

  it("202 com hash: resultado desconhecido, para conferir antes de repetir", async () => {
    const t = setup([operation("unknown")]);
    const failure = await t.run().catch((error) => error);
    expect(failure).toBeInstanceOf(TransactionOutcomeUnknownError);
    expect(failure.hash).toBe(HASH(5));
    expect(t.publicClient.waitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it("202 sem hash: o pedido existe mas nada foi enviado; mantém a chave para repetir", async () => {
    const t = setup([operation("pending", null)]);
    await expect(t.run()).rejects.toMatchObject({ code: "operation_pending" });
    expect(t.keys.size).toBe(1);
  });

  it("receipt com falha no RPC público vira transação revertida", async () => {
    const t = setup([operation("confirmed")], async () => receipt([], "reverted"));
    await expect(t.run()).rejects.toBeInstanceOf(TransactionRevertedError);
  });

  it("RPC público indisponível depois da confirmação da API vira resultado desconhecido", async () => {
    const t = setup([operation("confirmed")], async () => { throw new Error("timeout"); });
    await expect(t.run()).rejects.toBeInstanceOf(TransactionOutcomeUnknownError);
  });

  it("não deixa uma carteira de outro endereço participar: nada é assinado no navegador", async () => {
    const t = setup([operation("confirmed")]);
    await t.run({ functionName: "setMeterCustomer", args: [1n, OTHER] });
    expect(t.request.mock.calls[0].slice(0, 2)).toEqual(["PUT", "/v1/meters/1/customer"]);
  });
});
