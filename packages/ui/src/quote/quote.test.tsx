// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrlEquivalent, QuoteReference } from "./BrlEquivalent";
import { QuoteError, type EthBrlQuote } from "./ethBrl";
import { QuoteProvider } from "./QuoteProvider";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const START_MS = 1_800_000_000_000;
const ETH = 10n ** 18n;
const quoteAt = (price: bigint, sourceUpdatedAtMs: number): EthBrlQuote => ({
  priceBrlE8: price * 10n ** 8n,
  sourceUpdatedAt: BigInt(Math.floor(sourceUpdatedAtMs / 1000)),
  fetchedAt: BigInt(Math.floor(sourceUpdatedAtMs / 1000)),
  source: "CoinGecko"
});

// Avança o relógio falso e deixa as promessas do provider resolverem.
async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function setup(fetchQuote: () => Promise<EthBrlQuote>) {
  vi.useFakeTimers({ now: START_MS, toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
  return render(
    <QuoteProvider fetchQuote={fetchQuote}>
      <p data-testid="a"><BrlEquivalent amountWei={ETH} /></p>
      <p data-testid="b"><BrlEquivalent amountWei={2n * ETH} /></p>
      <QuoteReference amountWei={ETH} />
    </QuoteProvider>
  );
}

describe("QuoteProvider", () => {
  it("mostra carregamento e faz uma única consulta para vários componentes", async () => {
    let resolve!: (quote: EthBrlQuote) => void;
    const fetchQuote = vi.fn(() => new Promise<EthBrlQuote>((done) => { resolve = done; }));
    setup(fetchQuote);
    expect(screen.getAllByText("Consultando cotação…")).toHaveLength(2);
    expect(screen.getByText("Consultando cotação ETH/BRL…")).toBeTruthy();
    await act(async () => resolve(quoteAt(12_000n, START_MS)));
    expect(screen.getByTestId("a").textContent).toContain("≈ R$ 12.000,00");
    expect(screen.getByTestId("b").textContent).toContain("≈ R$ 24.000,00");
    expect(fetchQuote).toHaveBeenCalledTimes(1);
  });

  it("usa o cache até o próximo ciclo de 5 min e então atualiza só o equivalente", async () => {
    const fetchQuote = vi.fn()
      .mockResolvedValueOnce(quoteAt(12_000n, START_MS))
      .mockResolvedValueOnce(quoteAt(13_000n, START_MS + 5 * 60_000));
    setup(fetchQuote);
    await advance(0);
    expect(screen.getByTestId("a").textContent).toContain("R$ 12.000,00");
    await advance(4 * 60_000);
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    await advance(60_000);
    expect(fetchQuote).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("a").textContent).toContain("R$ 13.000,00");
  });

  it("após falha (429) mantém a última cotação válida, marca desatualizada após 15 min e some após 1 h", async () => {
    const fetchQuote = vi.fn()
      .mockResolvedValueOnce(quoteAt(12_000n, START_MS))
      .mockRejectedValue(new QuoteError("rate-limit", "429"));
    setup(fetchQuote);
    await advance(0);
    await advance(15 * 60_000);
    expect(screen.getByTestId("a").textContent).toContain("R$ 12.000,00");
    expect(screen.getByTestId("a").textContent).not.toContain("desatualizada");
    await advance(60_000);
    expect(screen.getByTestId("a").textContent).toContain("cotação desatualizada (há 16 min)");
    expect(screen.getByRole("note").textContent).toContain("Cotação desatualizada");
    await advance(45 * 60_000);
    expect(screen.getAllByText("Equivalente em R$ indisponível")).toHaveLength(2);
    expect(screen.getByText(/Equivalente em reais indisponível/)).toBeTruthy();
    // Sem retry agressivo: uma consulta por ciclo de 5 min (1 inicial + 12 em 61 min).
    expect(fetchQuote).toHaveBeenCalledTimes(13);
  });

  it("sem nenhuma cotação válida fica indisponível, nunca exibe R$ 0,00", async () => {
    setup(vi.fn().mockRejectedValue(new QuoteError("http", "503")));
    await advance(0);
    expect(screen.getAllByText("Equivalente em R$ indisponível")).toHaveLength(2);
    expect(document.body.textContent).not.toContain("R$ 0,00");
  });

  it("não troca uma cotação por outra mais antiga", async () => {
    const fetchQuote = vi.fn()
      .mockResolvedValueOnce(quoteAt(12_000n, START_MS))
      .mockResolvedValueOnce(quoteAt(11_000n, START_MS - 60_000));
    setup(fetchQuote);
    await advance(0);
    await advance(5 * 60_000);
    expect(screen.getByTestId("a").textContent).toContain("R$ 12.000,00");
  });
});

describe("BrlEquivalent / QuoteReference", () => {
  it("expõe cotação e horário em texto acessível e no title", async () => {
    setup(vi.fn().mockResolvedValue(quoteAt(12_000n, START_MS)));
    await advance(0);
    const line = screen.getByTestId("a").firstElementChild!;
    expect(line.getAttribute("title")).toMatch(/^Cotação CoinGecko: R\$ 12\.000,00 por ETH, atualizada em \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}\./);
    expect(line.querySelector(".ui-visually-hidden")?.textContent).toContain("equivalente aproximado em reais");
    expect(screen.getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH · fonte CoinGecko · atualizada em/)).toBeTruthy();
    expect(screen.getByText(/Conversão informativa e aproximada/)).toBeTruthy();
  });

  it("fora de um provider a conversão fica indisponível", () => {
    render(<BrlEquivalent amountWei={ETH} />);
    expect(screen.getByText("Equivalente em R$ indisponível")).toBeTruthy();
  });
});
