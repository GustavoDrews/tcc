import { describe, expect, it, vi } from "vitest";
import { stringToHex, type Address } from "viem";
import { classifyFailure, TransactionOutcomeUnknownError, TransactionRevertedError } from "../blockchain/errors";
import type { RegistryWrite, WritePhase, WriteResult } from "../blockchain/registry";
import { CUSTOMER, HASH, contractRevert, meterRegisteredLog, meterView, receipt, userRejection } from "../test/fixtures";
import { parseFirmwareVersion } from "./firmware";
import { meterStatus, statusSummary } from "./meterStatus";
import {
  emptyDraft,
  isRegistrationComplete,
  planRegistration,
  runRegistration,
  validateCustomer,
  validateFirmware,
  validateIdentification,
  type RegistrationDeps,
  type RegistrationProgress
} from "./registration";

describe("meterStatus", () => {
  it("só é operacional com medidor ativo e dispositivo ativado (enrollment)", () => {
    const status = meterStatus(meterView({ id: 1n }));
    expect(status.operational).toBe(true);
    expect(statusSummary(status)).toEqual({ label: "Operacional", tone: "success" });
  });

  it("a versão do firmware é só informativa: nem a ausência dela impede o medidor de ser operacional", () => {
    expect(meterStatus(meterView({ id: 1n, firmwareVersion: 0n })).operational).toBe(true);
    expect(meterStatus(meterView({ id: 1n, firmwareVersion: 20_000n })).issues).toEqual([]);
  });

  it("sem publicKey aguarda ativação, inativo é inativo e as causas se acumulam", () => {
    expect(statusSummary(meterStatus(meterView({ id: 1n, provisioned: false }))).label).toBe("Aguardando ativação");
    expect(statusSummary(meterStatus(meterView({ id: 1n, active: false }))).label).toBe("Inativo");
    const fresh = meterStatus(meterView({ id: 2n, active: false, provisioned: false, customer: null }));
    expect(fresh.operational).toBe(false);
    expect(fresh.issues).toEqual(["inactive", "awaiting-enrollment"]);
    expect(fresh.billable).toBe(false);
  });

  it("violação tem prioridade no resumo", () => {
    expect(statusSummary(meterStatus(meterView({ id: 1n, tamper: true, provisioned: false }))).label).toBe("Violação detectada");
  });

  it("sem cliente continua operacional, mas não faturável", () => {
    const status = meterStatus(meterView({ id: 1n, customer: null }));
    expect(status.operational).toBe(true);
    expect(status.billable).toBe(false);
  });
});

describe("parseFirmwareVersion", () => {
  it("usa a codificação major * 10000 + minor * 100 + patch", () => {
    expect(parseFirmwareVersion("1.5.0")).toBe(10_500n);
    expect(parseFirmwareVersion(" v1.4.0 ")).toBe(10_400n);
    expect(parseFirmwareVersion("12.34.56")).toBe(123_456n);
  });

  it.each(["", "1", "1.2", "1.2.3.4", "0.0.0", "1.100.0", "1.0.100", "a.b.c"])("recusa %j", (text) => {
    expect(parseFirmwareVersion(text)).toBeNull();
  });
});

describe("validação do cadastro", () => {
  it("exige campos obrigatórios", () => {
    expect(validateIdentification(emptyDraft, [])).toEqual({
      deviceId: "Informe o ID do dispositivo.",
      deviceIdentity: "Informe a identidade do dispositivo."
    });
  });

  it("limita a 32 bytes UTF-8, não a 32 caracteres", () => {
    const multibyte = "ç".repeat(17); // 17 caracteres, 34 bytes
    const errors = validateIdentification({ ...emptyDraft, deviceId: multibyte, deviceIdentity: "x".repeat(32) }, []);
    expect(errors.deviceId).toContain("excede o tamanho máximo");
    expect(errors.deviceIdentity).toBeUndefined();
  });

  // Mesma lista de services/oracle/test/validation.test.ts: o cadastro recusa o que o Oracle recusaria no enrollment.
  it.each(["ESP32-001", "a.b_c-1", "A".repeat(32)])("aceita o ID de dispositivo %s", (deviceId) => {
    expect(validateIdentification({ ...emptyDraft, deviceId, deviceIdentity: "id" }, []).deviceId).toBeUndefined();
  });

  it.each(["ESP 001", "medidor-ç", "-ESP", ".ESP", "_ESP"])("recusa o ID de dispositivo %j pelo formato", (deviceId) => {
    expect(validateIdentification({ ...emptyDraft, deviceId, deviceIdentity: "id" }, []).deviceId).toContain("começando por letra ou número");
  });

  it("mantém as mensagens de vazio e de tamanho máximo antes da de formato", () => {
    expect(validateIdentification({ ...emptyDraft, deviceId: "", deviceIdentity: "id" }, []).deviceId).toBe("Informe o ID do dispositivo.");
    expect(validateIdentification({ ...emptyDraft, deviceId: "A".repeat(33), deviceIdentity: "id" }, []).deviceId).toContain("excede o tamanho máximo");
  });

  it("antecipa DeviceAlreadyRegistered", () => {
    const errors = validateIdentification({ ...emptyDraft, deviceId: "DEMO-001", deviceIdentity: "id" }, [stringToHex("DEMO-001", { size: 32 })]);
    expect(errors.deviceId).toContain("Já existe");
  });

  it("a versão do firmware é obrigatória e precisa estar no formato x.y.z", () => {
    expect(validateFirmware(emptyDraft).firmwareVersion).toContain("Informe a versão");
    expect(validateFirmware({ ...emptyDraft, firmwareVersion: "2" }).firmwareVersion).toContain("formato 1.2.3");
    expect(validateFirmware({ ...emptyDraft, firmwareVersion: "1.5.0" })).toEqual({});
  });

  it("cliente é opcional, mas validado quando informado", () => {
    expect(validateCustomer(emptyDraft)).toEqual({});
    expect(validateCustomer({ ...emptyDraft, customer: "0x123" }).customer).toContain("inválido");
    expect(validateCustomer({ ...emptyDraft, customer: `0x${"0".repeat(40)}` }).customer).toContain("zero");
    expect(validateCustomer({ ...emptyDraft, customer: CUSTOMER })).toEqual({});
  });
});

const draft = { deviceId: "DEV-9", deviceIdentity: "identity-9", firmwareVersion: "1.5.0", customer: CUSTOMER };

function deps(overrides: Partial<RegistrationDeps> & { failures?: Record<string, unknown[]> } = {}) {
  const calls: RegistryWrite[] = [];
  const failures = overrides.failures ?? {};
  const chain = { customer: null as Address | null };
  const submit = vi.fn(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> => {
    calls.push(action);
    onPhase({ phase: "preparing" });
    const failure = failures[action.functionName]?.shift();
    if (failure) throw failure;
    onPhase({ phase: "awaiting-wallet" });
    onPhase({ phase: "confirming", hash: HASH(calls.length) });
    if (action.functionName === "setMeterCustomer") chain.customer = action.args[1];
    const logs = action.functionName === "registerMeter" ? [meterRegisteredLog(9n)] : [];
    return { hash: HASH(calls.length), receipt: receipt(logs) };
  });
  const progressLog: RegistrationProgress[] = [];
  return {
    calls,
    chain,
    progressLog,
    deps: {
      submit,
      readMeterState: vi.fn(async () => ({ ...chain })),
      findReceipt: vi.fn(async () => null),
      onProgress: (progress: RegistrationProgress) => progressLog.push(progress),
      ...overrides
    } satisfies RegistrationDeps
  };
}

describe("runRegistration", () => {
  it("executa registro (com a versão informativa) e cliente em sequência, com o meterId do evento", async () => {
    const harness = deps();
    const result = await runRegistration(planRegistration(draft), harness.deps);
    expect(harness.calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterCustomer"]);
    expect(harness.calls[0].args).toEqual([stringToHex("DEV-9", { size: 32 }), stringToHex("identity-9", { size: 32 }), 10_500n]);
    expect(harness.calls[1].args).toEqual([9n, CUSTOMER]);
    expect(result.meterId).toBe(9n);
    expect(isRegistrationComplete(result)).toBe(true);
    // Progresso intermediário passa pelos estados de transação antes de confirmar.
    expect(harness.progressLog.some((entry) => entry.steps.register.state === "running")).toBe(true);
  });

  it("sem cliente pula setMeterCustomer", async () => {
    const harness = deps();
    const result = await runRegistration(planRegistration({ ...draft, customer: "" }), harness.deps);
    expect(harness.calls.map((call) => call.functionName)).toEqual(["registerMeter"]);
    expect(result.steps.customer.state).toBe("skipped");
    expect(isRegistrationComplete(result)).toBe(true);
  });

  it("falha na associação do cliente deixa o medidor registrado; a retomada não repete registerMeter", async () => {
    const harness = deps({ failures: { setMeterCustomer: [userRejection()] } });
    const partial = await runRegistration(planRegistration(draft), harness.deps);
    expect(partial.meterId).toBe(9n);
    expect(partial.steps.register.state).toBe("confirmed");
    expect(partial.steps.customer).toMatchObject({ state: "failed", failure: { kind: "rejected", recoverable: true } });
    expect(isRegistrationComplete(partial)).toBe(false);

    const resumed = await runRegistration(partial, harness.deps);
    expect(harness.calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterCustomer", "setMeterCustomer"]);
    expect(isRegistrationComplete(resumed)).toBe(true);
  });

  it("revert do contrato é definitivo (versão zero é recusada)", async () => {
    const harness = deps({ failures: { registerMeter: [contractRevert("ZeroValue")] } });
    const partial = await runRegistration(planRegistration(draft), harness.deps);
    expect(partial.steps.register).toMatchObject({ state: "failed", failure: { kind: "contract", recoverable: false, errorName: "ZeroValue" } });
    expect(harness.calls).toHaveLength(1);
  });

  it("pula a associação que já está aplicada on-chain", async () => {
    const harness = deps();
    harness.chain.customer = CUSTOMER;
    const result = await runRegistration(planRegistration(draft, 5n), harness.deps);
    expect(harness.calls).toEqual([]);
    expect(result.steps.customer).toMatchObject({ state: "confirmed", note: "Cliente já associado" });
  });

  it("resultado desconhecido consulta o receipt antes de reenviar", async () => {
    const harness = deps({ failures: { setMeterCustomer: [new TransactionOutcomeUnknownError(HASH(77), new Error("timeout"))] } });
    const partial = await runRegistration(planRegistration(draft), harness.deps);
    expect(partial.steps.customer).toMatchObject({ state: "failed", failure: { kind: "unknown-outcome", hash: HASH(77) } });

    // Nó ainda sem receipt: nenhuma nova transação.
    const stillUnknown = await runRegistration(partial, harness.deps);
    expect(harness.calls.filter((call) => call.functionName === "setMeterCustomer")).toHaveLength(1);
    expect(stillUnknown.steps.customer.state).toBe("failed");

    // Receipt aparece com sucesso: marca como confirmada sem reenviar.
    vi.mocked(harness.deps.findReceipt).mockResolvedValueOnce(receipt());
    const done = await runRegistration(stillUnknown, harness.deps);
    expect(harness.calls.filter((call) => call.functionName === "setMeterCustomer")).toHaveLength(1);
    expect(done.steps.customer).toMatchObject({ state: "confirmed", hash: HASH(77) });
  });
});

describe("classifyFailure", () => {
  it("separa recuperáveis de definitivos", () => {
    expect(classifyFailure(userRejection())).toMatchObject({ kind: "rejected", recoverable: true });
    expect(classifyFailure(new TransactionRevertedError(HASH(1)))).toMatchObject({ kind: "reverted", recoverable: false, hash: HASH(1) });
    expect(classifyFailure(contractRevert("BillAlreadyExists"))).toMatchObject({ kind: "contract", recoverable: false, message: "Este período de leituras já foi cobrado." });
    expect(classifyFailure(new TypeError("fetch failed"))).toMatchObject({ kind: "network", recoverable: true });
    expect(classifyFailure(new Error("??"))).toMatchObject({ kind: "other", recoverable: false });
  });
});
