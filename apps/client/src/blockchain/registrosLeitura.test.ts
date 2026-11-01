import { describe, expect, it, vi } from "vitest";
import type { ConfigBlockchain } from "./config";
import { carregarRegistrosLeitura } from "./registro";

const config: ConfigBlockchain = { urlRpc: "http://rpc", chainId: 31337, enderecoRegistro: "0x5FbDB2315678afecb367f032d93F642f64180aa3" };
const TX = `0x${"ab".repeat(32)}` as const;
const log = (sequencia: bigint, blockNumber: bigint | null, alteracoes: Record<string, unknown> = {}) => ({
  blockNumber, transactionHash: TX, logIndex: 0,
  args: { idMedidor: 1n, sequencia, timestamp: 1_800_000_000n + sequencia, hashDados: `0x${"cd".repeat(32)}`, violacaoDetectada: false },
  ...alteracoes
});

function cliente(logs: unknown[]) {
  return {
    getBlockNumber: vi.fn(async () => 50n),
    getContractEvents: vi.fn(async () => logs),
    getBlock: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_900_000_000n + blockNumber }))
  };
}
const carregar = (falso: ReturnType<typeof cliente>) => carregarRegistrosLeitura(falso as never, config, 1n);

describe("carregarRegistrosLeitura", () => {
  it("consulta até o bloco capturado no início, filtra pelo medidor e busca cada bloco uma vez", async () => {
    const falso = cliente([log(1n, 10n), log(2n, 10n), log(3n, 20n)]);
    const resultado = await carregar(falso);
    expect(falso.getContractEvents).toHaveBeenCalledWith(expect.objectContaining({ eventName: "LeituraRegistrada", args: { idMedidor: 1n }, fromBlock: 0n, toBlock: 50n }));
    expect(falso.getBlock).toHaveBeenCalledTimes(2);
    expect(resultado.ultimoBloco).toBe(50n);
    expect(resultado.eventos.map((evento) => [evento.sequencia, evento.blockNumber, evento.blockTimestamp])).toEqual([
      [1n, 10n, 1_900_000_010n], [2n, 10n, 1_900_000_010n], [3n, 20n, 1_900_000_020n]
    ]);
    expect(resultado.eventos[0]).toMatchObject({ transactionHash: TX, logIndex: 0, timestamp: 1_800_000_001n, violacaoDetectada: false });
  });

  it("devolve lista vazia sem consultar blocos quando não há eventos", async () => {
    const falso = cliente([]);
    expect((await carregar(falso)).eventos).toEqual([]);
    expect(falso.getBlock).not.toHaveBeenCalled();
  });

  it("log incompleto ou erro de RPC lançam erro em vez de virar 'não localizado'", async () => {
    await expect(carregar(cliente([log(1n, null)]))).rejects.toThrow("evento sem bloco ou transação");
    await expect(carregar(cliente([log(1n, 10n, { args: { sequencia: 1n } })]))).rejects.toThrow("sem os campos da leitura");
    const falhando = cliente([log(1n, 10n)]);
    falhando.getBlock.mockRejectedValueOnce(new Error("HTTP 429"));
    await expect(carregar(falhando)).rejects.toThrow("HTTP 429");
    const abaixo = cliente([]);
    abaixo.getContractEvents.mockRejectedValueOnce(new Error("HTTP 502"));
    await expect(carregar(abaixo)).rejects.toThrow("HTTP 502");
  });
});
