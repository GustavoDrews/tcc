import { describe, expect, it } from "vitest";
import { billState, isBillOpen } from "./billing";

describe("estado da cobrança", () => {
  const base = { paid: false, cancelled: false, dueDate: 100n };

  it("cancelada prevalece sobre vencimento e não é pendência", () => {
    expect(billState({ ...base, cancelled: true }, 200n)).toBe("cancelled");
    expect(isBillOpen({ ...base, cancelled: true })).toBe(false);
  });

  it("paga, em aberto e vencida", () => {
    expect(billState({ ...base, paid: true }, 200n)).toBe("paid");
    expect(billState(base, 50n)).toBe("pending");
    expect(billState(base, 200n)).toBe("overdue");
    expect(isBillOpen(base)).toBe(true);
    expect(isBillOpen({ ...base, paid: true })).toBe(false);
  });
});
