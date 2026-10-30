import { beforeAll, describe, expect, it } from "vitest";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { classifyFailure } from "../blockchain/errors";
import {
  findReceipt,
  loadRegistrySnapshot,
  readMeterState,
  submitRegistryWrite,
  type RegistryWrite,
  type WritePhase
} from "../blockchain/registry";
import { createAnvilProvider, deployRegistry, type DeployedRegistry } from "../test/anvil";
import { meterStatus } from "./meterStatus";
import { isRegistrationComplete, planRegistration, runRegistration, type RegistrationDeps } from "./registration";

describe("Cadastro com a versão informativa do firmware contra EnergyRegistry real (Anvil)", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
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

  const write = (action: RegistryWrite) => submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), action);
  const nextMeterId = () => publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName: "nextMeterId" }) as Promise<bigint>;
  const viewOf = async (meterId: bigint) => (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.meter.id === meterId)!;

  it("registra o medidor com a versão e o cliente; sem enrollment ele ainda não é operacional", async () => {
    const result = await runRegistration(
      planRegistration({ deviceId: "INT-FW-1", deviceIdentity: "identity-int-1", firmwareVersion: "1.5.0", customer: chain.accounts[1] }),
      deps()
    );
    expect(isRegistrationComplete(result)).toBe(true);

    const view = await viewOf(result.meterId!);
    expect(view.meter.firmwareVersion).toBe(10_500n);
    expect(view.customer).toBe(chain.accounts[1]);
    expect(meterStatus(view).issues).toEqual(["awaiting-enrollment"]);
  });

  it("carteira recusou a associação do cliente: medidor fica registrado e a retomada não registra de novo", async () => {
    const provider = createAnvilProvider({ rejectSend: (index) => index === 1 });
    const partial = await runRegistration(
      planRegistration({ deviceId: "INT-FW-2", deviceIdentity: "identity-int-2", firmwareVersion: "1.4.0", customer: chain.accounts[2] }),
      deps(provider)
    );
    expect(partial.steps.register.state).toBe("confirmed");
    expect(partial.steps.customer).toMatchObject({ state: "failed", failure: { kind: "rejected", recoverable: true } });
    expect((await viewOf(partial.meterId!)).meter.firmwareVersion).toBe(10_400n);

    const meterCountBefore = await nextMeterId();
    const done = await runRegistration(partial, deps(provider));
    expect(isRegistrationComplete(done)).toBe(true);
    expect(await nextMeterId()).toBe(meterCountBefore);
    expect((await readMeterState(publicClient, chain.config, partial.meterId!)).customer).toBe(chain.accounts[2]);
    expect(provider.sends).toBe(3);
  });

  it("Device ID repetido e versão zero são recusados pelo contrato como falhas definitivas", async () => {
    const duplicate = await runRegistration(
      planRegistration({ deviceId: "INT-FW-1", deviceIdentity: "other", firmwareVersion: "1.5.0", customer: "" }),
      deps()
    );
    expect(duplicate.meterId).toBeNull();
    expect(duplicate.steps.register).toMatchObject({ state: "failed", failure: { errorName: "DeviceAlreadyRegistered", recoverable: false } });

    await expect(write({ functionName: "registerMeter", args: [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`, 0n] }))
      .rejects.toSatisfy((error) => classifyFailure(error).errorName === "ZeroValue");
  });

  it("owner corrige a versão informada mesmo com cliente associado; conta sem papel de operador não pode", async () => {
    const meterId = (await loadRegistrySnapshot(publicClient, chain.config)).meters.find((entry) => entry.customer === chain.accounts[1])!.meter.id;
    await write({ functionName: "setMeterFirmwareVersion", args: [meterId, 10_600n] });
    expect((await viewOf(meterId)).meter.firmwareVersion).toBe(10_600n);

    await expect(write({ functionName: "setMeterFirmwareVersion", args: [meterId, 0n] }))
      .rejects.toSatisfy((error) => classifyFailure(error).errorName === "ZeroValue");
    await expect(
      submitRegistryWrite(publicClient, chain.config, chain.accounts[3], createAnvilProvider(), { functionName: "setMeterFirmwareVersion", args: [meterId, 10_700n] })
    ).rejects.toSatisfy((error) => classifyFailure(error).errorName === "NotOperator");
  });

  it("a versão informativa não bloqueia leituras: o contrato aceita a leitura de um medidor recém-cadastrado", async () => {
    const meterId = (await nextMeterId()) - 1n;
    await chain.recordReading(meterId, await chain.blockTimestamp() + 1n, 100n, 1n);
    expect((await viewOf(meterId)).readings).toHaveLength(1);
  });
});
