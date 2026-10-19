import { parseEther } from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  ETH_BRL_URL,
  QuoteError,
  brlPerKwhToWeiPerWh,
  fetchEthBrlQuote,
  formatBrl,
  formatBrlEquivalent,
  formatQuotePrice,
  parseBrlInput,
  parseQuote,
  quoteStatus,
  weiToCentavos,
  type EthBrlQuote
} from "./ethBrl";

const NOW_MS = 1_800_000_000_000;
const NOW_S = BigInt(NOW_MS / 1000);
const E8 = 10n ** 8n;
const quote = (priceBrlE8: bigint, sourceUpdatedAt = NOW_S): EthBrlQuote => ({ priceBrlE8, sourceUpdatedAt, fetchedAt: NOW_S, source: "CoinGecko" });
const body = (brl: unknown, lastUpdatedAt: unknown = Number(NOW_S) - 30) => ({ ethereum: { brl, last_updated_at: lastUpdatedAt } });
const respond = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status }));

describe("conversão wei → ETH → BRL", () => {
  it("converte com ponto fixo e arredonda só no final, em centavos", () => {
    expect(weiToCentavos(parseEther("0.02"), 12_000n * E8)).toBe(24_000n);
    expect(formatBrlEquivalent(parseEther("0.02"), quote(12_000n * E8))).toBe("R$ 240,00");
    // 0,00000041666... ETH × R$ 12.000 = R$ 0,005 → arredonda half-up para R$ 0,01.
    expect(weiToCentavos(416_666_666_667n, 12_000n * E8)).toBe(1n);
    expect(weiToCentavos(416_666_666_666n, 12_000n * E8)).toBe(0n);
  });

  it("trata zero, valores de wei que arredondam a zero e valores muito grandes", () => {
    expect(formatBrlEquivalent(0n, quote(12_000n * E8))).toBe("R$ 0,00");
    expect(formatBrlEquivalent(1n, quote(12_000n * E8))).toBe("< R$ 0,01");
    expect(formatBrlEquivalent(40_500n, quote(12_000n * E8))).toBe("< R$ 0,01");
    // 10^30 wei = 10^12 ETH; bigint não estoura nem gera notação científica.
    expect(formatBrlEquivalent(10n ** 30n, quote(12_091_23186937n))).toBe("R$ 12.091.231.869.370.000,00");
  });

  it("formata em pt-BR com separador de milhar e duas casas", () => {
    expect(formatBrl(123_456_789n)).toBe("R$ 1.234.567,89");
    expect(formatBrl(5n)).toBe("R$ 0,05");
    expect(formatQuotePrice(quote(12_091_23186937n))).toBe("R$ 12.091,23");
  });
});

describe("parseQuote", () => {
  it("aceita a resposta do provedor e preserva o horário da fonte", () => {
    const parsed = parseQuote({ ethereum: { brl: 12091.231869368672, last_updated_at: 1_799_999_970 } }, NOW_MS);
    expect(parsed).toEqual({ priceBrlE8: 1_209_123_186_937n, sourceUpdatedAt: 1_799_999_970n, fetchedAt: NOW_S, source: "CoinGecko" });
  });

  it.each([
    ["sem ethereum", {}],
    ["nulo", null],
    ["preço ausente", { ethereum: { last_updated_at: 1 } }],
    ["preço nulo", body(null)],
    ["preço negativo", body(-1)],
    ["preço zero", body(0)],
    ["preço em string", body("12000")],
    ["notação científica", body(1e-9)],
    ["timestamp ausente", { ethereum: { brl: 12_000 } }],
    ["timestamp fracionário", body(12_000, 1.5)],
    ["timestamp no futuro", body(12_000, Number(NOW_S) + 3600)]
  ])("rejeita %s", (_label, json) => {
    expect(() => parseQuote(json, NOW_MS)).toThrow(QuoteError);
  });

  it("rejeita valores não finitos", () => {
    for (const brl of [Number.NaN, Number.POSITIVE_INFINITY]) expect(() => parseQuote(body(brl), NOW_MS)).toThrow(QuoteError);
  });
});

describe("fetchEthBrlQuote", () => {
  it("consulta só o par ETH/BRL, sem dados do usuário", async () => {
    const doFetch = respond(200, body(12_000));
    const result = await fetchEthBrlQuote({ fetch: doFetch, now: () => NOW_MS });
    expect(result.priceBrlE8).toBe(12_000n * E8);
    expect(doFetch).toHaveBeenCalledWith(ETH_BRL_URL, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(new URL(ETH_BRL_URL).searchParams.toString()).toBe("ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full");
  });

  it.each([
    [429, "rate-limit"],
    [503, "http"],
    [500, "http"]
  ])("HTTP %i → %s", async (status, kind) => {
    await expect(fetchEthBrlQuote({ fetch: respond(status, {}), now: () => NOW_MS })).rejects.toMatchObject({ kind });
  });

  it("JSON inválido e erro de rede viram QuoteError", async () => {
    await expect(fetchEthBrlQuote({ fetch: vi.fn(async () => new Response("<html>", { status: 200 })) })).rejects.toMatchObject({ kind: "invalid" });
    await expect(fetchEthBrlQuote({ fetch: vi.fn(async () => { throw new TypeError("Failed to fetch"); }) })).rejects.toMatchObject({ kind: "network" });
  });

  it("aborta após o tempo limite", async () => {
    const hanging = vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
    await expect(fetchEthBrlQuote({ fetch: hanging as typeof fetch, timeoutMs: 20 })).rejects.toMatchObject({ kind: "timeout" });
  });
});

describe("quoteStatus (idade pelo horário da fonte)", () => {
  it("atualizada até 15 min, desatualizada até 1 h, indisponível depois ou sem cotação", () => {
    const price = 12_000n * E8;
    expect(quoteStatus(null, NOW_S)).toBe("unavailable");
    expect(quoteStatus(quote(price, NOW_S - 15n * 60n), NOW_S)).toBe("fresh");
    expect(quoteStatus(quote(price, NOW_S - 15n * 60n - 1n), NOW_S)).toBe("stale");
    expect(quoteStatus(quote(price, NOW_S - 3600n), NOW_S)).toBe("stale");
    expect(quoteStatus(quote(price, NOW_S - 3601n), NOW_S)).toBe("unavailable");
  });

  it("uma resposta recém-chegada com last_updated_at antigo é desatualizada", () => {
    const parsed = parseQuote(body(12_000, Number(NOW_S) - 20 * 60), NOW_MS);
    expect(parsed.fetchedAt).toBe(NOW_S);
    expect(quoteStatus(parsed, NOW_S)).toBe("stale");
  });
});

describe("assistente de tarifa R$/kWh → wei/Wh", () => {
  it("aceita vírgula ou ponto e rejeita valores inválidos", () => {
    expect(parseBrlInput("0,98")).toBe(98_000_000n);
    expect(parseBrlInput(" 1.5 ")).toBe(150_000_000n);
    for (const text of ["", "0", "0,00", "-1", "abc", "1,2,3", "1e3", "0,123456789"]) expect(parseBrlInput(text)).toBeNull();
  });

  it("converte pela cotação com arredondamento half-up e volta a ~R$ 0,98/kWh", () => {
    // 0,98 / 12.000 × 10^15 = 81.666.666.666,67 → 81.666.666.667 wei/Wh
    const weiPerWh = brlPerKwhToWeiPerWh(98_000_000n, 12_000n * E8);
    expect(weiPerWh).toBe(81_666_666_667n);
    expect(formatBrlEquivalent(weiPerWh * 1000n, quote(12_000n * E8))).toBe("R$ 0,98");
    // Tarifa do Seed (81e9 wei/Wh) ≈ R$ 0,98/kWh com ETH a R$ 12.091,23.
    expect(formatBrlEquivalent(81_000_000_000n * 1000n, quote(12_091_23186937n))).toBe("R$ 0,98");
  });
});
