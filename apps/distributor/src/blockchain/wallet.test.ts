import { describe, expect, it } from "vitest";
import { connectWalletWithAccountPicker, isOwnerWallet } from "./wallet";
import type { InjectedProvider } from "../types/window";

const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const CLIENT_A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function fakeProvider(selected: string, calls: string[]): InjectedProvider {
  return {
    request: async ({ method }: { method: string }) => {
      calls.push(method);
      if (method === "wallet_requestPermissions") return [{ parentCapability: "eth_accounts" }];
      if (method === "eth_accounts") return [selected.toLowerCase()];
      if (method === "eth_chainId") return "0x7a69";
      throw new Error(`unexpected ${method}`);
    },
    on: () => undefined,
    removeListener: () => undefined
  } as unknown as InjectedProvider;
}

describe("seleção de conta da carteira", () => {
  it("reabre o seletor de contas e usa a conta escolhida", async () => {
    const calls: string[] = [];
    const wallet = await connectWalletWithAccountPicker(fakeProvider(CLIENT_A, calls));
    expect(calls[0]).toBe("wallet_requestPermissions");
    expect(wallet).toEqual({ address: CLIENT_A, chainId: 31337 });
  });

  it("reconhece o owner só na rede esperada, ignorando a capitalização", () => {
    const owner = { address: OWNER as `0x${string}`, chainId: 31337 };
    expect(isOwnerWallet(owner, OWNER.toLowerCase(), 31337)).toBe(true);
    expect(isOwnerWallet({ address: CLIENT_A as `0x${string}`, chainId: 31337 }, OWNER, 31337)).toBe(false);
    expect(isOwnerWallet({ ...owner, chainId: 1 }, OWNER, 31337)).toBe(false);
    expect(isOwnerWallet(null, OWNER, 31337)).toBe(false);
  });
});
