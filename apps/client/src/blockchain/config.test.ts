import { describe, expect, it } from "vitest";
import { getConsumptionWh, resolveBlockchainConfig } from "./config";

describe("blockchain configuration", () => {
  it("uses the local Anvil defaults and validates the registry address", () => {
    expect(
      resolveBlockchainConfig(undefined, "0x0000000000000000000000000000000000000001")
    ).toEqual({
      rpcUrl: "http://127.0.0.1:8545",
      chainId: 31337,
      registryAddress: "0x0000000000000000000000000000000000000001"
    });
  });

  it("rejects a missing or invalid registry address", () => {
    expect(() => resolveBlockchainConfig(undefined, undefined)).toThrow(
      "VITE_ENERGY_REGISTRY_ADDRESS"
    );
    expect(() => resolveBlockchainConfig(undefined, "invalid")).toThrow(
      "VITE_ENERGY_REGISTRY_ADDRESS"
    );
  });

  it("calculates Wh deltas with bigint and rejects a reset counter", () => {
    expect(getConsumptionWh(120n, 180n)).toBe(60n);
    expect(() => getConsumptionWh(180n, 120n)).toThrow("diminuiu");
  });
});
