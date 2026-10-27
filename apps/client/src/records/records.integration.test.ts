import { beforeAll, describe, expect, it } from "vitest";
import type { EnergyReading } from "@tcc/types/src/index";
import type { Hash, Hex } from "viem";
import { createRegistryPublicClient, energyRegistryAbi } from "../blockchain/clients";
import { loadReadingRecords } from "../blockchain/registry";
import { deployRegistry, type DeployedRegistry } from "../test/anvil";
import { buildRecords, computeReadingHash } from "./records";

// Contrato próprio no Anvil efêmero: bloco, transação e dataHash vêm de transações reais desta execução.
describe("Registros on-chain (Anvil)", () => {
  let chain: DeployedRegistry;
  let meterId: bigint;
  let emptyMeterId: bigint;
  let txs: Hash[];

  beforeAll(async () => {
    chain = await deployRegistry();
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    meterId = await chain.registerMeter("RECORDS-1", { firmware: 1n, customer: chain.accounts[1] });
    emptyMeterId = await chain.registerMeter("RECORDS-2", { firmware: 1n, customer: chain.accounts[1] });
    const now = await chain.blockTimestamp();
    txs = [await chain.recordReading(meterId, now - 7_200n, 10_000n, 1n), await chain.recordReading(meterId, now - 3_600n, 10_270n, 3n)];
  });

  const read = <T,>(functionName: string, args: readonly unknown[]) =>
    chain.publicClient.readContract({ address: chain.config.registryAddress, abi: energyRegistryAbi, functionName, args }) as Promise<T>;

  it("localiza bloco, transação e horário do bloco reais e confere o dataHash", async () => {
    const log = await loadReadingRecords(createRegistryPublicClient(chain.config), chain.config, meterId);
    const receipts = await Promise.all(txs.map((hash) => chain.publicClient.getTransactionReceipt({ hash })));
    expect(log.latestBlock).toBeGreaterThanOrEqual(receipts[1].blockNumber);
    expect(log.events.map((event) => event.sequence)).toEqual([1n, 3n]);
    expect(log.events.map((event) => event.transactionHash)).toEqual(txs);
    expect(log.events.map((event) => event.blockNumber)).toEqual(receipts.map((receipt) => receipt.blockNumber));
    for (const event of log.events) {
      expect(event.blockTimestamp).toBe((await chain.publicClient.getBlock({ blockNumber: event.blockNumber })).timestamp);
    }

    const readings = await Promise.all([0n, 1n].map((index) => read<EnergyReading>("getReading", [meterId, index])));
    for (const reading of readings) {
      const onChain = await read<Hex>("computeDataHash", [meterId, reading.timestamp, reading.voltageMv, reading.currentMa, reading.activePowerMw, reading.energyWh, reading.powerFactor, reading.sequence, reading.tamperDetected]);
      expect(computeReadingHash(meterId, reading)).toBe(reading.dataHash);
      expect(onChain).toBe(reading.dataHash);
    }

    const { records, orphanEvents } = buildRecords(meterId, readings, log);
    expect(orphanEvents).toEqual([]);
    expect(records.map((record) => [record.status, record.hash])).toEqual([["found", "valid"], ["found", "valid"]]);
    expect(records.map((record) => record.consumption)).toEqual([{ kind: "first" }, { kind: "ok", wh: 270n }]);
    expect(records[1].confirmations).toBe(log.latestBlock - receipts[1].blockNumber + 1n);
  });

  it("medidor sem leituras não traz eventos; leitura sem evento correspondente fica como não localizada", async () => {
    expect((await loadReadingRecords(createRegistryPublicClient(chain.config), chain.config, emptyMeterId)).events).toEqual([]);
    const reading = await read<EnergyReading>("getReading", [meterId, 0n]);
    const [record] = buildRecords(meterId, [reading], { latestBlock: await chain.publicClient.getBlockNumber(), events: [] }).records;
    expect(record).toMatchObject({ status: "not-found", hash: "valid", confirmations: null });
  });
});
