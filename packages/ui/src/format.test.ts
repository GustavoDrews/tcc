import { stringToHex } from "viem";
import { describe, expect, it } from "vitest";
import { bytes32ToText, formatDate, formatDay, formatKwh, formatWh } from "./format";

describe("formatKwh", () => {
  it("converte Wh inteiro para kWh com exatamente 3 casas", () => {
    expect(formatKwh(0n)).toBe("0,000 kWh");
    expect(formatKwh(999n)).toBe("0,999 kWh");
    expect(formatKwh(1000n)).toBe("1,000 kWh");
    expect(formatKwh(1234567n)).toBe("1.234,567 kWh");
    expect(formatKwh(-250n)).toBe("−0,250 kWh");
  });

  it("não perde precisão com bigint acima de Number.MAX_SAFE_INTEGER", () => {
    expect(formatKwh(9007199254740993001n)).toBe("9.007.199.254.740.993,001 kWh");
  });
});

describe("datas", () => {
  it("exibe horários no fuso America/Sao_Paulo, independente do fuso do processo", () => {
    // 2026-03-01T02:30:00Z = 28/02/2026 23:30 em São Paulo (UTC−3).
    expect(formatDay(1772332200n)).toBe("28/02/2026");
    expect(formatDate(1772332200n)).toBe("28/02/2026, 23:30");
  });
});

describe("bytes32ToText", () => {
  it("decodifica identificadores UTF-8 preenchidos com zeros", () => {
    expect(bytes32ToText(stringToHex("DEMO-001", { size: 32 }))).toBe("DEMO-001");
  });

  it("retorna null para bytes não textuais", () => {
    expect(bytes32ToText(`0x${"00".repeat(31)}01`)).toBeNull();
  });
});

it("formatWh usa separador pt-BR", () => {
  expect(formatWh(12345n)).toBe("12.345 Wh");
});
