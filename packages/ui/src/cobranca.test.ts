import { describe, expect, it } from "vitest";
import { estadoCobranca, isCobrancaEmAberto } from "./cobranca";

describe("estado da cobrança", () => {
  const base = { paga: false, cancelada: false, vencimento: 100n };

  it("cancelada prevalece sobre vencimento e não é pendência", () => {
    expect(estadoCobranca({ ...base, cancelada: true }, 200n)).toBe("cancelada");
    expect(isCobrancaEmAberto({ ...base, cancelada: true })).toBe(false);
  });

  it("paga, em aberto e vencida", () => {
    expect(estadoCobranca({ ...base, paga: true }, 200n)).toBe("paga");
    expect(estadoCobranca(base, 50n)).toBe("pendente");
    expect(estadoCobranca(base, 200n)).toBe("vencida");
    expect(isCobrancaEmAberto(base)).toBe(true);
    expect(isCobrancaEmAberto({ ...base, paga: true })).toBe(false);
  });
});
