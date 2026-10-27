import { createWalletClient, http } from "viem";
import { anvil } from "viem/chains";
import { beforeAll, describe, expect, it } from "vitest";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { classifyFailure } from "../blockchain/errors";
import {
  findReceipt,
  loadFirmwareCatalog,
  loadMeterHistory,
  loadRegistrySnapshot,
  readMeterState,
  submitRegistryWrite,
  type RegistryWrite,
  type WritePhase
} from "../blockchain/registry";
import { createAnvilProvider, deployRegistry, type DeployedRegistry } from "../test/anvil";
import { meterStatus, needsConfiguration } from "./meterStatus";
import { isRegistrationComplete, planRegistration, runRegistration, type RegistrationDeps } from "./registration";

describe("Cadastro com firmware contra EnergyRegistry real (Anvil)", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    await chain.ownerWrite("registerFirmware", [2n, `0x${"b2".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [2n]);
    await chain.ownerWrite("revokeFirmware", [2n]);
    await chain.ownerWrite("registerFirmware", [3n, `0x${"c3".repeat(32)}`, 2n, "Notas de teste"]);
  });

  function deps(provider = createAnvilProvider()): RegistrationDeps {
    return {
      submit: (action: RegistryWrite, onPhase: (phase: WritePhase) => void) =>
        submitRegistryWrite(publicClient, chain.config, chain.owner, provider, action, onPhase),
      readMeterState: (meterId) => readMeterState(publicClient, chain.config, meterId),
      findReceipt: (hash) => findReceipt(publicClient, hash),
      onProgress: () => undefined
    };
  }

  const nextMeterId = () => publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "nextMeterId" }) as Promise<bigint>;

  it("carrega só as versões autorizadas (revogada e não autorizada ficam de fora)", async () => {
    const catalog = await loadFirmwareCatalog(publicClient, chain.config);
    expect(catalog.all.map((firmware) => firmware.version)).toEqual([1n, 2n, 3n]);
    expect(catalog.authorized.map((firmware) => firmware.version)).toEqual([1n]);
  });

  it("registra e atribui o firmware selecionado; sem enrollment o medidor não é operacional", async () => {
    const result = await runRegistration(
      planRegistration({ deviceId: "INT-FW-1", deviceIdentity: "identity-int-1", firmwareVersion: "1", customer: chain.accounts[1] }),
      deps()
    );
    expect(isRegistrationComplete(result)).toBe(true);

    const snapshot = await loadRegistrySnapshot(publicClient, chain.config);
    const view = snapshot.meters.find((entry) => entry.meter.id === result.meterId)!;
    expect(view.meter.firmwareVersion).toBe(1n);
    expect(view.customer).toBe(chain.accounts[1]);
    const status = meterStatus(view);
    expect(status.operational).toBe(false);
    expect(status.issues).toEqual(["awaiting-enrollment"]);
    expect(needsConfiguration(status)).toBe(false);
  });

  it("falha ao atribuir versão revogada: medidor fica pendente; retomada conclui sem novo registerMeter", async () => {
    const harness = deps();
    const partial = await runRegistration(
      planRegistration({ deviceId: "INT-FW-2", deviceIdentity: "identity-int-2", firmwareVersion: "2", customer: "" }),
      harness
    );
    expect(partial.steps.register.state).toBe("confirmed");
    expect(partial.steps.firmware).toMatchObject({
      state: "failed",
      failure: { kind: "contract", recoverable: false, errorName: "FirmwareNotAuthorized" }
    });

    const pendingView = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.meter.id === partial.meterId)!;
    const pendingStatus = meterStatus(pendingView);
    expect(pendingStatus.operational).toBe(false);
    expect(needsConfiguration(pendingStatus)).toBe(true);
    expect(pendingStatus.issues).toContain("no-firmware");

    const meterCountBefore = await nextMeterId();
    // Operador escolhe outra versão: mesma progressão, firmware volta à fila.
    const resumed = await runRegistration(
      { ...partial, firmwareVersion: 1n, steps: { ...partial.steps, firmware: { state: "pending" } } },
      harness
    );
    expect(isRegistrationComplete(resumed)).toBe(true);
    expect(await nextMeterId()).toBe(meterCountBefore);
    expect((await readMeterState(publicClient, chain.config, partial.meterId!)).firmwareVersion).toBe(1n);
  });

  it("carteira recusou o firmware: falha recuperável e retomada idempotente", async () => {
    const provider = createAnvilProvider({ rejectSend: (index) => index === 1 });
    const partial = await runRegistration(
      planRegistration({ deviceId: "INT-FW-3", deviceIdentity: "identity-int-3", firmwareVersion: "1", customer: "" }),
      deps(provider)
    );
    expect(partial.steps.firmware).toMatchObject({ state: "failed", failure: { kind: "rejected", recoverable: true } });
    const done = await runRegistration(partial, deps(provider));
    expect(isRegistrationComplete(done)).toBe(true);
    expect(provider.sends).toBe(3);
  });

  it("Device ID repetido é rejeitado pelo contrato e classificado como definitivo", async () => {
    const result = await runRegistration(
      planRegistration({ deviceId: "INT-FW-1", deviceIdentity: "other", firmwareVersion: "1", customer: "" }),
      deps()
    );
    expect(result.meterId).toBeNull();
    expect(result.steps.register).toMatchObject({ state: "failed", failure: { errorName: "DeviceAlreadyRegistered", recoverable: false } });
  });

  it("registra, autoriza e atribui nova versão e altera o intervalo de envio pela camada da UI", async () => {
    const write = (action: RegistryWrite) => submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), action);
    const meterId = (await nextMeterId()) - 1n;
    await write({ functionName: "registerFirmware", args: [10100n, `0x${"d4".repeat(32)}`, 1n, "Notas de teste"] });
    await write({ functionName: "authorizeFirmware", args: [10100n] });
    await write({ functionName: "setMeterFirmware", args: [meterId, 10100n] });
    await write({ functionName: "setMeterReportInterval", args: [meterId, 300n] });

    const view = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.meter.id === meterId)!;
    expect(view.meter.firmwareVersion).toBe(10100n);
    expect(view.firmware?.firmwareHash).toBe(`0x${"d4".repeat(32)}`);
    expect(view.reportIntervalSeconds).toBe(300n);
    // Só o Oracle registra a versão em execução; sem dispositivo ela continua desconhecida.
    expect(view.runningFirmwareVersion).toBe(0n);

    // Simula o Oracle (o helper de deploy autoriza o owner como Oracle) informando a versão: o snapshot da UI passa a mostrá-la.
    await chain.ownerWrite("reportRunningFirmware", [meterId, 10100n, `0x${"d4".repeat(32)}`]);
    const updated = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.meter.id === meterId)!;
    expect(updated.runningFirmwareVersion).toBe(10100n);
    expect(updated).toMatchObject({ runningFirmwareHash: `0x${"d4".repeat(32)}`, runningFirmwareDivergent: false });

    // Código diferente do publicado: o contrato marca a divergência e o status da UI passa a bloquear leituras.
    await chain.ownerWrite("reportRunningFirmware", [meterId, 10100n, `0x${"e5".repeat(32)}`]);
    const divergent = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.meter.id === meterId)!;
    expect(divergent.runningFirmwareDivergent).toBe(true);
    expect(meterStatus(divergent).issues).toContain("running-firmware-divergent");
    const history = await loadMeterHistory(publicClient, chain.config, meterId);
    expect(history.filter((event) => event.kind === "running-reported").map((event) => event.codeMatches)).toEqual([false, true]);

    await expect(write({ functionName: "setMeterReportInterval", args: [meterId, 30n] }))
      .rejects.toSatisfy((error) => classifyFailure(error).errorName === "ReportIntervalInvalid");
    await expect(write({ functionName: "registerFirmware", args: [10100n, `0x${"d4".repeat(32)}`, 1n, "Notas de teste"] }))
      .rejects.toSatisfy((error) => classifyFailure(error).errorName === "FirmwareAlreadyRegistered");
  });

  it("medidor com cliente: atribuição direta é recusada; proposta só vale após o cliente aprovar", async () => {
    const write = (action: RegistryWrite) => submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), action);
    // INT-FW-1 foi cadastrado com o cliente accounts[1].
    const meterId = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.customer === chain.accounts[1])!.meter.id;
    await write({ functionName: "registerFirmware", args: [10500n, `0x${"e5".repeat(32)}`, 1n, "Notas de teste"] });
    await write({ functionName: "authorizeFirmware", args: [10500n] });

    await expect(write({ functionName: "setMeterFirmware", args: [meterId, 10500n] }))
      .rejects.toSatisfy((error) => classifyFailure(error).errorName === "CustomerConsentRequired");

    await write({ functionName: "proposeMeterFirmware", args: [meterId, 10500n] });
    await write({ functionName: "proposeMeterReportInterval", args: [meterId, 600n] });
    let view = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.meter.id === meterId)!;
    expect(view.meter.firmwareVersion).toBe(1n);
    expect(view.firmwareProposal).toMatchObject({ version: 10500n, enforceableAt: 0n });
    expect(view.intervalProposal).toMatchObject({ exists: true, intervalSeconds: 600n });

    // O cliente decide com a própria carteira (conta desbloqueada do Anvil).
    const customerClient = createWalletClient({ account: chain.accounts[1], chain: anvil, transport: http(chain.config.rpcUrl) });
    const approval = await customerClient.writeContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "approveMeterFirmware", args: [meterId, 10500n] });
    await publicClient.waitForTransactionReceipt({ hash: approval });

    view = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.meter.id === meterId)!;
    expect(view.meter.firmwareVersion).toBe(10500n);
    expect(view.firmwareProposal.version).toBe(0n);

    await write({ functionName: "cancelMeterProposals", args: [meterId] });
    const history = await loadMeterHistory(publicClient, chain.config, meterId);
    expect(history.slice(0, 3).map((event) => event.kind)).toEqual(["proposals-cancelled", "firmware-approved", "firmware-applied"]);
    expect(history.find((event) => event.kind === "interval-proposed")?.value).toBe(600n);
  });

  it("escrita de conta sem permissão é rejeitada (NotOwner)", async () => {
    await expect(
      submitRegistryWrite(publicClient, chain.config, chain.accounts[2], createAnvilProvider(), { functionName: "setMeterFirmware", args: [1n, 1n] })
    ).rejects.toSatisfy((error) => classifyFailure(error).errorName === "NotOwner");
  });
});
