import { describe, expect, it } from "vitest";
import { aplicarContasAlteradas, conectarCarteiraEscolhendoConta, isCarteiraOwner } from "./carteira";
import type { ProvedorInjetado } from "../types/window";

const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const CLIENTE_A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function provedorFalso(selecionado: string, chamadas: string[]): ProvedorInjetado {
  return {
    request: async ({ method }: { method: string }) => {
      chamadas.push(method);
      if (method === "wallet_requestPermissions") return [{ capacidadePai: "eth_accounts" }];
      if (method === "eth_accounts") return [selecionado.toLowerCase()];
      if (method === "eth_chainId") return "0x7a69";
      throw new Error(`unexpected ${method}`);
    },
    on: () => undefined,
    removeListener: () => undefined
  } as unknown as ProvedorInjetado;
}

describe("seleção de conta da carteira", () => {
  it("reabre o seletor de contas e usa a conta escolhida", async () => {
    const chamadas: string[] = [];
    const carteira = await conectarCarteiraEscolhendoConta(provedorFalso(CLIENTE_A, chamadas));
    expect(chamadas[0]).toBe("wallet_requestPermissions");
    expect(carteira).toEqual({ endereco: CLIENTE_A, chainId: 31337 });
  });

  it("acompanha accountsChanged entre owner e cliente", () => {
    const owner = { endereco: OWNER as `0x${string}`, chainId: 31337 };
    const comoCliente = aplicarContasAlteradas(owner, [CLIENTE_A.toLowerCase()]);
    expect(comoCliente?.endereco).toBe(CLIENTE_A);
    expect(isCarteiraOwner(comoCliente, OWNER, 31337)).toBe(false);
    const voltaAoOwner = aplicarContasAlteradas(comoCliente, [OWNER.toLowerCase()]);
    expect(isCarteiraOwner(voltaAoOwner, OWNER, 31337)).toBe(true);
    expect(aplicarContasAlteradas(owner, [])).toBeNull();
    expect(aplicarContasAlteradas(null, [OWNER])).toBeNull();
  });
});
