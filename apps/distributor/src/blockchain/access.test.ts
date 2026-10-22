import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { accessKey, ownerCheck, resolveAccess, type AccessCheck } from "./access";
import { verifyAdminAccess } from "./registry";
import type { BlockchainConfig } from "./config";
import type { ConnectedWallet } from "./wallet";

const OWNER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const OTHER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const base = { configError: "", hasProvider: true, connecting: false, expectedChainId: 31337 };
const owner: ConnectedWallet = { address: OWNER, chainId: 31337 };

function resolve(wallet: ConnectedWallet | null, check: AccessCheck | null = null, extra: Partial<typeof base> = {}) {
  return resolveAccess({ ...base, ...extra, wallet, check }).kind;
}

describe("estado de acesso ao portal", () => {
  it("cobre configuração, ausência de carteira, conexão e rede", () => {
    expect(resolve(null, null, { configError: "x" })).toBe("config-error");
    expect(resolve(null, null, { hasProvider: false })).toBe("no-provider");
    expect(resolve(null)).toBe("disconnected");
    expect(resolve(null, null, { connecting: true })).toBe("connecting");
    expect(resolve({ ...owner, chainId: 1 })).toBe("wrong-network");
  });

  it("autoriza só com verificação feita para a mesma conta e rede", () => {
    const key = accessKey(owner)!;
    expect(resolve(owner)).toBe("checking");
    expect(resolve(owner, { key, status: "checking" })).toBe("checking");
    expect(resolve(owner, ownerCheck(key, OWNER, owner))).toBe("authorized");
    expect(resolve(owner, { key, status: "error", message: "falhou" })).toBe("check-error");
    // Owner com outra capitalização continua o mesmo endereço.
    expect(resolve(owner, ownerCheck(key, OWNER.toLowerCase() as Address, owner))).toBe("authorized");
  });

  it("verificação de outra conta ou rede nunca vale para a atual", () => {
    const ownerAuthorized = ownerCheck(accessKey(owner)!, OWNER, owner);
    const other: ConnectedWallet = { address: OTHER, chainId: 31337 };
    expect(resolve(other, ownerAuthorized)).toBe("checking");
    expect(resolve(other, ownerCheck(accessKey(other)!, OWNER, other))).toBe("unauthorized");
    expect(accessKey({ ...owner, chainId: 1 })).not.toBe(accessKey(owner));
  });

  it("trocar de conta mantém o painel aberto durante o seletor, até a conta mudar", () => {
    const key = accessKey(owner)!;
    expect(resolve(owner, ownerCheck(key, OWNER, owner), { connecting: true })).toBe("authorized");
  });
});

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
