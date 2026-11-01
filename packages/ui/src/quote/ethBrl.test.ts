import { parseEther } from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  URL_ETH_BRL,
  ErroCotacao,
  brlPorKwhParaWeiPorWh,
  buscarCotacaoEthBrl,
  formatarBrl,
  formatarEquivalenteBrl,
  formatarPrecoCotacao,
  lerEntradaBrl,
  lerCotacao,
  estadoCotacao,
  weiParaCentavos,
  type CotacaoEthBrl
} from "./ethBrl";

const AGORA_MS = 1_800_000_000_000;
const AGORA_S = BigInt(AGORA_MS / 1000);
const E8 = 10n ** 8n;
const cotacao = (precoBrlE8: bigint, fonteAtualizadaEm = AGORA_S): CotacaoEthBrl => ({ precoBrlE8, fonteAtualizadaEm, buscadoEm: AGORA_S, fonte: "CoinGecko" });
const corpo = (brl: unknown, ultimaAtualizacaoEm: unknown = Number(AGORA_S) - 30) => ({ ethereum: { brl, last_updated_at: ultimaAtualizacaoEm } });
const responder = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status }));

describe("conversão wei → ETH → BRL", () => {
  it("converte com ponto fixo e arredonda só no final, em centavos", () => {
    expect(weiParaCentavos(parseEther("0.02"), 12_000n * E8)).toBe(24_000n);
    expect(formatarEquivalenteBrl(parseEther("0.02"), cotacao(12_000n * E8))).toBe("R$ 240,00");
    // 0,00000041666... ETH × R$ 12.000 = R$ 0,005 → arredonda half-up para R$ 0,01.
    expect(weiParaCentavos(416_666_666_667n, 12_000n * E8)).toBe(1n);
    expect(weiParaCentavos(416_666_666_666n, 12_000n * E8)).toBe(0n);
  });

  it("trata zero, valores de wei que arredondam a zero e valores muito grandes", () => {
    expect(formatarEquivalenteBrl(0n, cotacao(12_000n * E8))).toBe("R$ 0,00");
    expect(formatarEquivalenteBrl(1n, cotacao(12_000n * E8))).toBe("< R$ 0,01");
    expect(formatarEquivalenteBrl(40_500n, cotacao(12_000n * E8))).toBe("< R$ 0,01");
    // 10^30 wei = 10^12 ETH; bigint não estoura nem gera notação científica.
    expect(formatarEquivalenteBrl(10n ** 30n, cotacao(12_091_23186937n))).toBe("R$ 12.091.231.869.370.000,00");
  });

  it("formata em pt-BR com separador de milhar e duas casas", () => {
    expect(formatarBrl(123_456_789n)).toBe("R$ 1.234.567,89");
    expect(formatarBrl(5n)).toBe("R$ 0,05");
    expect(formatarPrecoCotacao(cotacao(12_091_23186937n))).toBe("R$ 12.091,23");
  });
});

describe("lerCotacao", () => {
  it("aceita a resposta do provedor e preserva o horário da fonte", () => {
    const lido = lerCotacao({ ethereum: { brl: 12091.231869368672, last_updated_at: 1_799_999_970 } }, AGORA_MS);
    expect(lido).toEqual({ precoBrlE8: 1_209_123_186_937n, fonteAtualizadaEm: 1_799_999_970n, buscadoEm: AGORA_S, fonte: "CoinGecko" });
  });

  it.each([
    ["sem ethereum", {}],
    ["nulo", null],
    ["preço ausente", { ethereum: { last_updated_at: 1 } }],
    ["preço nulo", corpo(null)],
    ["preço negativo", corpo(-1)],
    ["preço zero", corpo(0)],
    ["preço em string", corpo("12000")],
    ["notação científica", corpo(1e-9)],
    ["timestamp ausente", { ethereum: { brl: 12_000 } }],
    ["timestamp fracionário", corpo(12_000, 1.5)],
    ["timestamp no futuro", corpo(12_000, Number(AGORA_S) + 3600)]
  ])("rejeita %s", (_rotulo, json) => {
    expect(() => lerCotacao(json, AGORA_MS)).toThrow(ErroCotacao);
  });

  it("rejeita valores não finitos", () => {
    for (const brl of [Number.NaN, Number.POSITIVE_INFINITY]) expect(() => lerCotacao(corpo(brl), AGORA_MS)).toThrow(ErroCotacao);
  });
});

describe("buscarCotacaoEthBrl", () => {
  it("consulta só o par ETH/BRL, sem dados do usuário", async () => {
    const buscar = responder(200, corpo(12_000));
    const resultado = await buscarCotacaoEthBrl({ fetch: buscar, agora: () => AGORA_MS });
    expect(resultado.precoBrlE8).toBe(12_000n * E8);
    expect(buscar).toHaveBeenCalledWith(URL_ETH_BRL, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(new URL(URL_ETH_BRL).searchParams.toString()).toBe("ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full");
  });

  it.each([
    [429, "limite"],
    [503, "http"],
    [500, "http"]
  ])("HTTP %i → %s", async (status, tipo) => {
    await expect(buscarCotacaoEthBrl({ fetch: responder(status, {}), agora: () => AGORA_MS })).rejects.toMatchObject({ tipo });
  });

  it("JSON inválido e erro de rede viram ErroCotacao", async () => {
    await expect(buscarCotacaoEthBrl({ fetch: vi.fn(async () => new Response("<html>", { status: 200 })) })).rejects.toMatchObject({ tipo: "invalida" });
    await expect(buscarCotacaoEthBrl({ fetch: vi.fn(async () => { throw new TypeError("Failed to fetch"); }) })).rejects.toMatchObject({ tipo: "rede" });
  });

  it("aborta após o tempo limite", async () => {
    const pendurado = vi.fn((_url: string | URL | Request, iniciar?: RequestInit) =>
      new Promise<Response>((_resolve, recusar) => iniciar?.signal?.addEventListener("abort", () => recusar(iniciar.signal!.reason))));
    await expect(buscarCotacaoEthBrl({ fetch: pendurado as typeof fetch, prazoMs: 20 })).rejects.toMatchObject({ tipo: "prazo-esgotado" });
  });
});

describe("estadoCotacao (idade pelo horário da fonte)", () => {
  it("atualizada até 15 min, desatualizada até 1 h, indisponível depois ou sem cotação", () => {
    const preco = 12_000n * E8;
    expect(estadoCotacao(null, AGORA_S)).toBe("indisponivel");
    expect(estadoCotacao(cotacao(preco, AGORA_S - 15n * 60n), AGORA_S)).toBe("atual");
    expect(estadoCotacao(cotacao(preco, AGORA_S - 15n * 60n - 1n), AGORA_S)).toBe("defasada");
    expect(estadoCotacao(cotacao(preco, AGORA_S - 3600n), AGORA_S)).toBe("defasada");
    expect(estadoCotacao(cotacao(preco, AGORA_S - 3601n), AGORA_S)).toBe("indisponivel");
  });

  it("uma resposta recém-chegada com last_updated_at antigo é desatualizada", () => {
    const lido = lerCotacao(corpo(12_000, Number(AGORA_S) - 20 * 60), AGORA_MS);
    expect(lido.buscadoEm).toBe(AGORA_S);
    expect(estadoCotacao(lido, AGORA_S)).toBe("defasada");
  });
});

describe("assistente de tarifa R$/kWh → wei/Wh", () => {
  it("aceita vírgula ou ponto e rejeita valores inválidos", () => {
    expect(lerEntradaBrl("0,98")).toBe(98_000_000n);
    expect(lerEntradaBrl(" 1.5 ")).toBe(150_000_000n);
    for (const texto of ["", "0", "0,00", "-1", "abc", "1,2,3", "1e3", "0,123456789"]) expect(lerEntradaBrl(texto)).toBeNull();
  });

  it("converte pela cotação com arredondamento half-up e volta a ~R$ 0,98/kWh", () => {
    // 0,98 / 12.000 × 10^15 = 81.666.666.666,67 → 81.666.666.667 wei/Wh
    const weiPorWh = brlPorKwhParaWeiPorWh(98_000_000n, 12_000n * E8);
    expect(weiPorWh).toBe(81_666_666_667n);
    expect(formatarEquivalenteBrl(weiPorWh * 1000n, cotacao(12_000n * E8))).toBe("R$ 0,98");
    // Tarifa do Seed (81e9 wei/Wh) ≈ R$ 0,98/kWh com ETH a R$ 12.091,23.
    expect(formatarEquivalenteBrl(81_000_000_000n * 1000n, cotacao(12_091_23186937n))).toBe("R$ 0,98");
  });
});
