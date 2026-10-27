import { describe, expect, it, vi } from "vitest";
import { stringToHex, type Address } from "viem";
import { classifyFailure, TransactionOutcomeUnknownError, TransactionRevertedError } from "../blockchain/errors";
import type { RegistryWrite, WritePhase, WriteResult } from "../blockchain/registry";
import { loadFirmwareCatalog } from "../blockchain/registry";
import type { BlockchainConfig } from "../blockchain/config";
import { CUSTOMER, HASH, contractRevert, firmware, meterRegisteredLog, meterView, receipt, userRejection } from "../test/fixtures";
import { meterStatus, needsConfiguration, statusSummary } from "./meterStatus";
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

const config: BlockchainConfig = { rpcUrl: "http://127.0.0.1:1", chainId: 31337, registryAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3" };

describe("meterStatus", () => {
  it("só é operacional com ativo, firmware autorizado e enrollment", () => {
    const status = meterStatus(meterView({ id: 1n }));
    expect(status.operational).toBe(true);
    expect(statusSummary(status)).toEqual({ label: "Operacional", tone: "success" });
  });

  it("medidor sem firmware nunca é operacional e fica pendente de configuração", () => {
    const status = meterStatus(meterView({ id: 1n, firmware: null }));
    expect(status.operational).toBe(false);
    expect(status.issues).toContain("no-firmware");
    expect(needsConfiguration(status)).toBe(true);
    expect(statusSummary(status).label).toBe("Pendente de configuração");
    // Mesmo sem enrollment e sem cliente, a causa de configuração aparece.
    const fresh = meterStatus(meterView({ id: 2n, firmware: null, provisioned: false, customer: null }));
    expect(fresh.operational).toBe(false);
    expect(fresh.issues).toEqual(["no-firmware", "awaiting-enrollment"]);
    expect(fresh.billable).toBe(false);
  });

  it("firmware revogado deixa de ser operacional", () => {
    const status = meterStatus(meterView({ id: 1n, firmware: firmware(1n, false) }));
    expect(status.issues).toEqual(["firmware-revoked"]);
    expect(status.operational).toBe(false);
  });

  it("sem publicKey aguarda enrollment, inativo é inativo", () => {
    expect(statusSummary(meterStatus(meterView({ id: 1n, provisioned: false }))).label).toBe("Aguardando ativação");
    expect(statusSummary(meterStatus(meterView({ id: 1n, active: false }))).label).toBe("Inativo");
  });

  it("código em execução divergente bloqueia leituras e tem resumo próprio", () => {
    const status = meterStatus(meterView({ id: 1n, runningFirmwareVersion: 1n, runningFirmwareHash: `0x${"cd".repeat(32)}`, runningFirmwareDivergent: true }));
    expect(status.issues).toEqual(["running-firmware-divergent"]);
    expect(status.operational).toBe(false);
    expect(statusSummary(status)).toEqual({ label: "Software divergente", tone: "danger" });
    // Violação continua tendo prioridade no resumo.
    expect(statusSummary(meterStatus(meterView({ id: 1n, tamper: true, runningFirmwareDivergent: true }))).label).toBe("Violação detectada");
  });

  it("sem cliente continua operacional, mas não faturável", () => {
    const status = meterStatus(meterView({ id: 1n, customer: null }));
    expect(status.operational).toBe(true);
    expect(status.billable).toBe(false);
  });
});

describe("loadFirmwareCatalog", () => {
  it("lista só versões autorizadas a partir de getFirmwareVersions + getFirmware", async () => {
    const versions = { 1: firmware(1n), 2: firmware(2n, false), 3: firmware(3n, true, 2n) };
    const readContract = vi.fn(async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      if (functionName === "getFirmwareVersions") return [1n, 2n, 3n];
      return versions[Number(args![0]) as 1 | 2 | 3];
    });
    const catalog = await loadFirmwareCatalog({ readContract } as never, config);
    expect(catalog.all).toHaveLength(3);
    expect(catalog.authorized.map((entry) => entry.version)).toEqual([1n, 3n]);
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

  it("firmware é obrigatório e precisa estar autorizado", () => {
    expect(validateFirmware(emptyDraft, []).firmwareVersion).toContain("Não há versão");
    expect(validateFirmware(emptyDraft, [firmware(1n)]).firmwareVersion).toContain("Selecione");
    expect(validateFirmware({ ...emptyDraft, firmwareVersion: "2" }, [firmware(1n)]).firmwareVersion).toContain("não está autorizada");
    expect(validateFirmware({ ...emptyDraft, firmwareVersion: "1" }, [firmware(1n)])).toEqual({});
  });

  it("cliente é opcional, mas validado quando informado", () => {
    expect(validateCustomer(emptyDraft)).toEqual({});
    expect(validateCustomer({ ...emptyDraft, customer: "0x123" }).customer).toContain("inválido");
    expect(validateCustomer({ ...emptyDraft, customer: `0x${"0".repeat(40)}` }).customer).toContain("zero");
    expect(validateCustomer({ ...emptyDraft, customer: CUSTOMER })).toEqual({});
  });
});

const draft = { deviceId: "DEV-9", deviceIdentity: "identity-9", firmwareVersion: "1", customer: CUSTOMER };

function deps(overrides: Partial<RegistrationDeps> & { failures?: Record<string, unknown[]> } = {}) {
  const calls: RegistryWrite[] = [];
  const failures = overrides.failures ?? {};
  const chain = { firmwareVersion: 0n, customer: null as Address | null };
  const submit = vi.fn(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> => {
    calls.push(action);
    onPhase({ phase: "preparing" });
    const failure = failures[action.functionName]?.shift();
    if (failure) throw failure;
    onPhase({ phase: "awaiting-wallet" });
    onPhase({ phase: "confirming", hash: HASH(calls.length) });
    if (action.functionName === "setMeterFirmware") chain.firmwareVersion = action.args[1];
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
  it("executa registro, firmware e cliente em sequência com o meterId do evento", async () => {
    const harness = deps();
    const result = await runRegistration(planRegistration(draft), harness.deps);
    expect(harness.calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterFirmware", "setMeterCustomer"]);
    expect(harness.calls[1].args).toEqual([9n, 1n]);
    expect(harness.calls[0].args[0]).toBe(stringToHex("DEV-9", { size: 32 }));
    expect(result.meterId).toBe(9n);
    expect(isRegistrationComplete(result)).toBe(true);
    // Progresso intermediário passa pelos estados de transação antes de confirmar.
    expect(harness.progressLog.some((entry) => entry.steps.register.state === "running")).toBe(true);
  });

  it("sem cliente pula setMeterCustomer", async () => {
    const harness = deps();
    const result = await runRegistration(planRegistration({ ...draft, customer: "" }), harness.deps);
    expect(harness.calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterFirmware"]);
    expect(result.steps.customer.state).toBe("skipped");
    expect(isRegistrationComplete(result)).toBe(true);
  });

  it("falha no firmware deixa o medidor registrado e pendente; a retomada não repete registerMeter", async () => {
    const harness = deps({ failures: { setMeterFirmware: [userRejection()] } });
    const partial = await runRegistration(planRegistration(draft), harness.deps);
    expect(partial.meterId).toBe(9n);
    expect(partial.steps.register.state).toBe("confirmed");
    expect(partial.steps.firmware).toMatchObject({ state: "failed", failure: { kind: "rejected", recoverable: true } });
    expect(partial.steps.customer.state).toBe("pending");
    expect(isRegistrationComplete(partial)).toBe(false);

    const resumed = await runRegistration(partial, harness.deps);
    expect(harness.calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterFirmware", "setMeterFirmware", "setMeterCustomer"]);
    expect(isRegistrationComplete(resumed)).toBe(true);
  });

  it("revert do contrato no firmware é definitivo", async () => {
    const harness = deps({ failures: { setMeterFirmware: [contractRevert("FirmwareNotAuthorized")] } });
    const partial = await runRegistration(planRegistration(draft), harness.deps);
    expect(partial.steps.firmware).toMatchObject({
      state: "failed",
      failure: { kind: "contract", recoverable: false, errorName: "FirmwareNotAuthorized" }
    });
    const regression = classifyFailure(contractRevert("SecurityVersionRegression"));
    expect(regression).toMatchObject({ recoverable: false, errorName: "SecurityVersionRegression" });
  });

  it("modo retomada (Concluir configuração) não registra de novo e pula etapa já aplicada on-chain", async () => {
    const harness = deps();
    harness.chain.firmwareVersion = 1n;
    const result = await runRegistration(planRegistration({ ...draft, deviceId: "", deviceIdentity: "" }, 5n), harness.deps);
    expect(harness.calls.map((call) => call.functionName)).toEqual(["setMeterCustomer"]);
    expect(harness.calls[0].args[0]).toBe(5n);
    expect(result.steps.firmware).toMatchObject({ state: "confirmed", note: "Firmware já atribuído" });
  });

  it("resultado desconhecido consulta o receipt antes de reenviar", async () => {
    const harness = deps({ failures: { setMeterFirmware: [new TransactionOutcomeUnknownError(HASH(77), new Error("timeout"))] } });
    const partial = await runRegistration(planRegistration(draft), harness.deps);
    expect(partial.steps.firmware).toMatchObject({ state: "failed", failure: { kind: "unknown-outcome", hash: HASH(77) } });

    // Nó ainda sem receipt: nenhuma nova transação.
    const stillUnknown = await runRegistration(partial, harness.deps);
    expect(harness.calls.filter((call) => call.functionName === "setMeterFirmware")).toHaveLength(1);
    expect(stillUnknown.steps.firmware.state).toBe("failed");

    // Receipt aparece com sucesso: marca como confirmada sem reenviar.
    vi.mocked(harness.deps.findReceipt).mockResolvedValueOnce(receipt());
    harness.chain.firmwareVersion = 1n;
    const done = await runRegistration(stillUnknown, harness.deps);
    expect(harness.calls.filter((call) => call.functionName === "setMeterFirmware")).toHaveLength(1);
    expect(done.steps.firmware).toMatchObject({ state: "confirmed", hash: HASH(77) });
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
