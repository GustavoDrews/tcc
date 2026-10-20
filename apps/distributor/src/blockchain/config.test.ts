import { describe, expect, it } from "vitest";
import { getConsumptionWh, resolveBlockchainConfig } from "./config";

describe("configuração da blockchain", () => {
  it("usa os padrões do Anvil local e valida o endereço do registry", () => {
    expect(
      resolveBlockchainConfig(undefined, "0x0000000000000000000000000000000000000001")
    ).toEqual({
      rpcUrl: "http://127.0.0.1:8545",
      chainId: 31337,
      registryAddress: "0x0000000000000000000000000000000000000001"
    });
  });

  it("rejeita endereço do registry ausente ou inválido", () => {
    expect(() => resolveBlockchainConfig(undefined, undefined)).toThrow(
      "VITE_ENERGY_REGISTRY_ADDRESS"
    );
    expect(() => resolveBlockchainConfig(undefined, "invalid")).toThrow(
      "VITE_ENERGY_REGISTRY_ADDRESS"
    );
  });

  it("calcula deltas de Wh com bigint e rejeita contador reiniciado", () => {
    expect(getConsumptionWh(120n, 180n)).toBe(60n);
    expect(() => getConsumptionWh(180n, 120n)).toThrow("diminuiu");
  });
});
