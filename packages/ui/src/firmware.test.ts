import { describe, expect, it } from "vitest";
import { formatFirmwareVersion, formatReportInterval } from "./firmware";

describe("firmware", () => {
  it("formata a versão codificada no contrato", () => {
    expect(formatFirmwareVersion(10000n)).toBe("v1.0.0");
    expect(formatFirmwareVersion(10203n)).toBe("v1.2.3");
  });

  it("formata o intervalo de envio em linguagem de usuário", () => {
    expect(formatReportInterval(0n)).toContain("Padrão do medidor");
    expect(formatReportInterval(86_400n)).toBe("A cada 24 h");
    expect(formatReportInterval(2n * 86_400n)).toBe("A cada 2 dias");
    expect(formatReportInterval(43_200n)).toBe("A cada 12 h");
    expect(formatReportInterval(300n)).toBe("A cada 5 min");
  });
});
