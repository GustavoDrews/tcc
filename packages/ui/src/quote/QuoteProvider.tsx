import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { QuoteError, REFRESH_MS, fetchEthBrlQuote, quoteStatus, type EthBrlQuote, type QuoteStatus } from "./ethBrl";

export interface QuoteState {
  quote: EthBrlQuote | null;
  status: QuoteStatus;
  error: QuoteError | null;
  nowSeconds: bigint;
}

// Sem provider (ex.: testes de componente), a conversão aparece como indisponível e o ETH segue intacto.
const QuoteContext = createContext<QuoteState>({ quote: null, status: "unavailable", error: null, nowSeconds: 0n });

interface QuoteProviderProps {
  children: ReactNode;
  fetchQuote?: () => Promise<EthBrlQuote>;
  refreshMs?: number;
  now?: () => number;
}

const defaultFetch = () => fetchEthBrlQuote();
const STATUS_TICK_MS = 60_000;

// Uma consulta compartilhada por app; falhas mantêm a última cotação válida e só tentam de novo no próximo ciclo.
export function QuoteProvider({ children, fetchQuote = defaultFetch, refreshMs = REFRESH_MS, now = Date.now }: QuoteProviderProps) {
  const [quote, setQuote] = useState<EthBrlQuote | null>(null);
  const [error, setError] = useState<QuoteError | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    const load = () =>
      fetchQuote()
        .then((fresh) => {
          if (!active) return;
          // Uma resposta de cache intermediário pode ser mais antiga que a cotação já exibida.
          setQuote((current) => (current && current.sourceUpdatedAt > fresh.sourceUpdatedAt ? current : fresh));
          setError(null);
        })
        .catch((reason: unknown) => {
          if (active) setError(reason instanceof QuoteError ? reason : new QuoteError("network", "Falha ao consultar a cotação."));
        })
        .finally(() => { if (active) setAttempted(true); });
    void load();
    const refresh = setInterval(load, refreshMs);
    // Reavalia a idade sem rede, para a cotação virar "desatualizada"/"indisponível" mesmo sem nova resposta.
    const tick = setInterval(() => setTick((value) => value + 1), STATUS_TICK_MS);
    return () => {
      active = false;
      clearInterval(refresh);
      clearInterval(tick);
    };
  }, [fetchQuote, refreshMs]);

  const nowSeconds = BigInt(Math.floor(now() / 1000));
  const status: QuoteStatus = !attempted && !quote ? "loading" : quoteStatus(quote, nowSeconds);
  const value = useMemo(() => ({ quote, status, error, nowSeconds }), [quote, status, error, nowSeconds]);
  return <QuoteContext.Provider value={value}>{children}</QuoteContext.Provider>;
}

export function useEthBrlQuote(): QuoteState {
  return useContext(QuoteContext);
}
