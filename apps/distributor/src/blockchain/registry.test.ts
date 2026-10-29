import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { verifyAdminAccess } from "./registry";
import type { BlockchainConfig } from "./config";

const OWNER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const OTHER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

describe("verifyAdminAccess", () => {
  const config: BlockchainConfig = { rpcUrl: "http://127.0.0.1:8545", chainId: 31337, registryAddress: OWNER };
  const client = (chainId: number, bytecode: string | undefined, owner: Address = OWNER) =>
    ({ getChainId: async () => chainId, getBytecode: async () => bytecode, readContract: async () => owner }) as never;

  it("confere rede do RPC, contrato no endereço e devolve owner()", async () => {
    await expect(verifyAdminAccess(client(1, "0x60"), config)).rejects.toThrow("rede #1");
    await expect(verifyAdminAccess(client(31337, undefined), config)).rejects.toThrow("Registro não encontrado");
    await expect(verifyAdminAccess(client(31337, "0x60", OTHER), config)).resolves.toBe(OTHER);
  });
});
