import { describe, expect, it } from "vitest";
import { getConsumoWh, resolverConfigBlockchain } from "./config";

describe("configuração da blockchain", () => {
  it("usa os padrões do Anvil local e valida o endereço do registry", () => {
    expect(
      resolverConfigBlockchain(undefined, "0x0000000000000000000000000000000000000001")
    ).toEqual({
      urlRpc: "http://127.0.0.1:8545",
      chainId: 31337,
      enderecoRegistro: "0x0000000000000000000000000000000000000001"
    });
  });

  it("rejeita endereço do registry ausente ou inválido", () => {
    expect(() => resolverConfigBlockchain(undefined, undefined)).toThrow(
      "VITE_ENDERECO_REGISTRO_ENERGIA"
    );
    expect(() => resolverConfigBlockchain(undefined, "invalid")).toThrow(
      "VITE_ENDERECO_REGISTRO_ENERGIA"
    );
  });

  it("calcula deltas de Wh com bigint e rejeita contador reiniciado", () => {
    expect(getConsumoWh(120n, 180n)).toBe(60n);
    expect(() => getConsumoWh(180n, 120n)).toThrow("diminuiu");
  });
});
