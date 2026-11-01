import { describe, expect, it } from "vitest";
import { formatarVersaoFirmware } from "./firmware";

describe("firmware", () => {
  it("formata a versão codificada no contrato", () => {
    expect(formatarVersaoFirmware(10000n)).toBe("v1.0.0");
    expect(formatarVersaoFirmware(10203n)).toBe("v1.2.3");
  });
});
