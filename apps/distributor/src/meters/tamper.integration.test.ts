import { decodeEventLog } from "viem";
import { beforeAll, describe, expect, it } from "vitest";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { classifyFailure } from "../blockchain/errors";
import { loadRegistrySnapshot, submitRegistryWrite, type RegistryWrite } from "../blockchain/registry";
import { createAnvilProvider, deployRegistry, type DeployedRegistry } from "../test/anvil";
import { meterStatus } from "./meterStatus";

describe("Distribuidora: regularização de violação no Anvil", () => {
  let chain: DeployedRegistry;
  let publicClient: ReturnType<typeof createRegistryPublicClient>;
  let meterId: bigint;

  const ownerSubmit = (action: RegistryWrite) => submitRegistryWrite(publicClient, chain.config, chain.owner, createAnvilProvider(), action);
  const meterTamper = async () => (await loadRegistrySnapshot(publicClient, chain.config)).meters.find(({ meter }) => meter.id === meterId)!;
  const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => classifyFailure(error).message);

  beforeAll(async () => {
    chain = await deployRegistry();
    publicClient = createRegistryPublicClient(chain.config);
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    meterId = await chain.registerMeter("TAMPER-1", { firmware: 1n, customer: chain.accounts[1] });
    const now = await chain.blockTimestamp();
    await chain.recordReading(meterId, now - 3_600n, 1_000n, 1n);
    await chain.recordReading(meterId, now - 1_800n, 1_100n, 2n, true);
  });

  it("owner regulariza com motivo; histórico mantém a marcação e leituras normais voltam a ser aceitas", async () => {
    expect(meterStatus(await meterTamper()).tamper).toBe(true);
    expect(await failure(ownerSubmit({ functionName: "clearTamper", args: [meterId, ""] }))).toBe("Informe o motivo da regularização.");

    // Conta sem permissão: o contrato rejeita (a UI não é a autorização).
    const notOwner = await failure(submitRegistryWrite(publicClient, chain.config, chain.accounts[1], createAnvilProvider(), {
      functionName: "clearTamper", args: [meterId, "tentativa do cliente"]
    }));
    expect(notOwner).toBe("A carteira conectada não tem permissão de administrador.");

    const { receipt } = await ownerSubmit({ functionName: "clearTamper", args: [meterId, "OS 123: lacre conferido"] });
    const event = receipt.logs
      .map((log) => { try { return decodeEventLog({ abi: energyRegistryAbi, data: log.data, topics: log.topics }); } catch { return null; } })
      .find((decoded) => decoded?.eventName === "TamperCleared");
    expect(event?.args).toMatchObject({ meterId, reason: "OS 123: lacre conferido" });

    const view = await meterTamper();
    expect(meterStatus(view).tamper).toBe(false);
    expect(view.readings.map((reading) => reading.tamperDetected)).toEqual([false, true]);
    expect(await failure(ownerSubmit({ functionName: "clearTamper", args: [meterId, "de novo"] }))).toBe("O medidor não tem violação registrada para regularizar.");

    await chain.recordReading(meterId, await chain.blockTimestamp(), 1_200n, 3n);
    expect((await meterTamper()).readings.at(-1)?.tamperDetected).toBe(false);
  });
});
