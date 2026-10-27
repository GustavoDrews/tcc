import { describe, expect, it, vi } from "vitest";
import type { BlockchainConfig } from "./config";
import { loadReadingRecords } from "./registry";

const config: BlockchainConfig = { rpcUrl: "http://rpc", chainId: 31337, registryAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3" };
const TX = `0x${"ab".repeat(32)}` as const;
const log = (sequence: bigint, blockNumber: bigint | null, overrides: Record<string, unknown> = {}) => ({
  blockNumber, transactionHash: TX, logIndex: 0,
  args: { meterId: 1n, sequence, timestamp: 1_800_000_000n + sequence, dataHash: `0x${"cd".repeat(32)}`, tamperDetected: false },
  ...overrides
});

function client(logs: unknown[]) {
  return {
    getBlockNumber: vi.fn(async () => 50n),
    getContractEvents: vi.fn(async () => logs),
    getBlock: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_900_000_000n + blockNumber }))
  };
}
const load = (fake: ReturnType<typeof client>) => loadReadingRecords(fake as never, config, 1n);

describe("loadReadingRecords", () => {
  it("consulta até o bloco capturado no início, filtra pelo medidor e busca cada bloco uma vez", async () => {
    const fake = client([log(1n, 10n), log(2n, 10n), log(3n, 20n)]);
    const result = await load(fake);
    expect(fake.getContractEvents).toHaveBeenCalledWith(expect.objectContaining({ eventName: "ReadingRecorded", args: { meterId: 1n }, fromBlock: 0n, toBlock: 50n }));
    expect(fake.getBlock).toHaveBeenCalledTimes(2);
    expect(result.latestBlock).toBe(50n);
    expect(result.events.map((event) => [event.sequence, event.blockNumber, event.blockTimestamp])).toEqual([
      [1n, 10n, 1_900_000_010n], [2n, 10n, 1_900_000_010n], [3n, 20n, 1_900_000_020n]
    ]);
    expect(result.events[0]).toMatchObject({ transactionHash: TX, logIndex: 0, timestamp: 1_800_000_001n, tamperDetected: false });
  });

  it("devolve lista vazia sem consultar blocos quando não há eventos", async () => {
    const fake = client([]);
    expect((await load(fake)).events).toEqual([]);
    expect(fake.getBlock).not.toHaveBeenCalled();
  });

  it("log incompleto ou erro de RPC lançam erro em vez de virar 'não localizado'", async () => {
    await expect(load(client([log(1n, null)]))).rejects.toThrow("evento sem bloco ou transação");
    await expect(load(client([log(1n, 10n, { args: { sequence: 1n } })]))).rejects.toThrow("sem os campos da leitura");
    const failing = client([log(1n, 10n)]);
    failing.getBlock.mockRejectedValueOnce(new Error("HTTP 429"));
    await expect(load(failing)).rejects.toThrow("HTTP 429");
    const down = client([]);
    down.getContractEvents.mockRejectedValueOnce(new Error("HTTP 502"));
    await expect(load(down)).rejects.toThrow("HTTP 502");
  });
});
