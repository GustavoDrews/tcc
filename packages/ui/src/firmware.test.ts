import { describe, expect, it } from "vitest";
import { formatFirmwareVersion } from "./firmware";

describe("firmware", () => {
  it("formata a versão codificada no contrato", () => {
    expect(formatFirmwareVersion(10000n)).toBe("v1.0.0");
    expect(formatFirmwareVersion(10203n)).toBe("v1.2.3");
  });
});
