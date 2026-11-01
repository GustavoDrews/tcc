// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EquivalenteBrl, ReferenciaCotacao } from "./EquivalenteBrl";
import { ErroCotacao, type CotacaoEthBrl } from "./ethBrl";
import { ProvedorCotacao } from "./ProvedorCotacao";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const INICIO_MS = 1_800_000_000_000;
const ETH = 10n ** 18n;
const cotacaoEm = (preco: bigint, fonteAtualizadaEmMs: number): CotacaoEthBrl => ({
  precoBrlE8: preco * 10n ** 8n,
  fonteAtualizadaEm: BigInt(Math.floor(fonteAtualizadaEmMs / 1000)),
  buscadoEm: BigInt(Math.floor(fonteAtualizadaEmMs / 1000)),
  fonte: "CoinGecko"
});

// Avança o relógio falso e deixa as promessas do provedor resolverem.
async function avancar(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function preparar(buscarCotacao: () => Promise<CotacaoEthBrl>) {
  vi.useFakeTimers({ now: INICIO_MS, toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
  return render(
    <ProvedorCotacao buscarCotacao={buscarCotacao}>
      <p data-testid="a"><EquivalenteBrl valorWei={ETH} /></p>
      <p data-testid="b"><EquivalenteBrl valorWei={2n * ETH} /></p>
      <ReferenciaCotacao valorWei={ETH} />
    </ProvedorCotacao>
  );
}

describe("ProvedorCotacao", () => {
  it("mostra carregamento e faz uma única consulta para vários componentes", async () => {
    let resolve!: (cotacao: CotacaoEthBrl) => void;
    const buscarCotacao = vi.fn(() => new Promise<CotacaoEthBrl>((concluido) => { resolve = concluido; }));
    preparar(buscarCotacao);
    expect(screen.getAllByText("Consultando cotação…")).toHaveLength(2);
    expect(screen.getByText("Consultando cotação ETH/BRL…")).toBeTruthy();
    await act(async () => resolve(cotacaoEm(12_000n, INICIO_MS)));
    expect(screen.getByTestId("a").textContent).toContain("≈ R$ 12.000,00");
    expect(screen.getByTestId("b").textContent).toContain("≈ R$ 24.000,00");
    expect(buscarCotacao).toHaveBeenCalledTimes(1);
  });

  it("usa o cache até o próximo ciclo de 5 min e então atualiza só o equivalente", async () => {
    const buscarCotacao = vi.fn()
      .mockResolvedValueOnce(cotacaoEm(12_000n, INICIO_MS))
      .mockResolvedValueOnce(cotacaoEm(13_000n, INICIO_MS + 5 * 60_000));
    preparar(buscarCotacao);
    await avancar(0);
    expect(screen.getByTestId("a").textContent).toContain("R$ 12.000,00");
    await avancar(4 * 60_000);
    expect(buscarCotacao).toHaveBeenCalledTimes(1);
    await avancar(60_000);
    expect(buscarCotacao).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("a").textContent).toContain("R$ 13.000,00");
  });

  it("após falha (429) mantém a última cotação válida, marca desatualizada após 15 min e some após 1 h", async () => {
    const buscarCotacao = vi.fn()
      .mockResolvedValueOnce(cotacaoEm(12_000n, INICIO_MS))
      .mockRejectedValue(new ErroCotacao("limite", "429"));
    preparar(buscarCotacao);
    await avancar(0);
    await avancar(15 * 60_000);
    expect(screen.getByTestId("a").textContent).toContain("R$ 12.000,00");
    expect(screen.getByTestId("a").textContent).not.toContain("desatualizada");
    await avancar(60_000);
    expect(screen.getByTestId("a").textContent).toContain("cotação desatualizada (há 16 min)");
    expect(screen.getByRole("note").textContent).toContain("Cotação desatualizada");
    await avancar(45 * 60_000);
    expect(screen.getAllByText("Equivalente em R$ indisponível")).toHaveLength(2);
    expect(screen.getByText(/Equivalente em reais indisponível/)).toBeTruthy();
    // Sem repetir agressivo: uma consulta por ciclo de 5 min (1 inicial + 12 em 61 min).
    expect(buscarCotacao).toHaveBeenCalledTimes(13);
  });

  it("sem nenhuma cotação válida fica indisponível, nunca exibe R$ 0,00", async () => {
    preparar(vi.fn().mockRejectedValue(new ErroCotacao("http", "503")));
    await avancar(0);
    expect(screen.getAllByText("Equivalente em R$ indisponível")).toHaveLength(2);
    expect(document.body.textContent).not.toContain("R$ 0,00");
  });

  it("não troca uma cotação por outra mais antiga", async () => {
    const buscarCotacao = vi.fn()
      .mockResolvedValueOnce(cotacaoEm(12_000n, INICIO_MS))
      .mockResolvedValueOnce(cotacaoEm(11_000n, INICIO_MS - 60_000));
    preparar(buscarCotacao);
    await avancar(0);
    await avancar(5 * 60_000);
    expect(screen.getByTestId("a").textContent).toContain("R$ 12.000,00");
  });
});

describe("EquivalenteBrl / ReferenciaCotacao", () => {
  it("expõe cotação e horário em texto acessível e no title", async () => {
    preparar(vi.fn().mockResolvedValue(cotacaoEm(12_000n, INICIO_MS)));
    await avancar(0);
    const linha = screen.getByTestId("a").firstElementChild!;
    expect(linha.getAttribute("title")).toMatch(/^Cotação CoinGecko: R\$ 12\.000,00 por ETH, atualizada em \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}\./);
    expect(linha.querySelector(".ui-visualmente-oculto")?.textContent).toContain("equivalente aproximado em reais");
    expect(screen.getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH · fonte CoinGecko · atualizada em/)).toBeTruthy();
    expect(screen.getByText(/Conversão informativa e aproximada/)).toBeTruthy();
  });

  it("fora de um provider a conversão fica indisponível", () => {
    render(<EquivalenteBrl valorWei={ETH} />);
    expect(screen.getByText("Equivalente em R$ indisponível")).toBeTruthy();
  });
});
