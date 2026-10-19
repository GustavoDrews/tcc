import { formatDate } from "../format";
import { formatBrlEquivalent, formatQuotePrice, quoteAgeSeconds, type EthBrlQuote } from "./ethBrl";
import { useEthBrlQuote } from "./QuoteProvider";

function referenceText(quote: EthBrlQuote, stale: boolean): string {
  return `Cotação ${quote.source}: ${formatQuotePrice(quote)} por ETH, atualizada em ${formatDate(quote.sourceUpdatedAt)}${stale ? " (desatualizada)" : ""}.`;
}

function ageLabel(quote: EthBrlQuote, nowSeconds: bigint): string {
  const minutes = quoteAgeSeconds(quote, nowSeconds) / 60n;
  return `há ${minutes.toString()} min`;
}

// Linha secundária sob o valor em ETH. Nunca exibe o ETH: quem chama continua mostrando o valor devido.
// `unit` acrescenta a unidade ao valor (ex.: "/kWh" para tarifa convertida com amountWei = wei/Wh × 1000).
export function BrlEquivalent({ amountWei, unit = "" }: { amountWei: bigint; unit?: string }) {
  const { quote, status, nowSeconds } = useEthBrlQuote();
  if (status === "loading") return <small className="ui-brl">Consultando cotação…</small>;
  if (status === "unavailable" || !quote) return <small className="ui-brl">Equivalente em R$ indisponível</small>;
  const stale = status === "stale";
  const reference = referenceText(quote, stale);
  return (
    <small className={stale ? "ui-brl ui-brl-stale" : "ui-brl"} title={`${reference} Valor informativo; o valor devido é o em ETH.`}>
      ≈ {formatBrlEquivalent(amountWei, quote)}{unit}
      {stale && ` · cotação desatualizada (${ageLabel(quote, nowSeconds)})`}
      <span className="ui-visually-hidden"> (equivalente aproximado em reais. {reference})</span>
    </small>
  );
}

// Bloco com o equivalente, a cotação de referência e o aviso de que a conversão é aproximada.
export function QuoteReference({ amountWei }: { amountWei?: bigint }) {
  const { quote, status, nowSeconds } = useEthBrlQuote();
  const disclaimer = "Conversão informativa e aproximada; pode variar com a cotação e não altera o valor devido em ETH.";
  if (status === "loading") return <div className="ui-quote"><p className="ui-muted">Consultando cotação ETH/BRL…</p></div>;
  if (status === "unavailable" || !quote) {
    return (
      <div className="ui-quote">
        <p>Equivalente em reais indisponível no momento: sem cotação ETH/BRL recente. O valor devido é o valor em ETH.</p>
      </div>
    );
  }
  const stale = status === "stale";
  return (
    <div className={stale ? "ui-quote ui-quote-stale" : "ui-quote"}>
      {amountWei !== undefined && <p className="ui-quote-amount">≈ {formatBrlEquivalent(amountWei, quote)}</p>}
      <p>
        Cotação de referência: {formatQuotePrice(quote)} / ETH · fonte {quote.source} · atualizada em {formatDate(quote.sourceUpdatedAt)}
      </p>
      {stale && <p role="note">Cotação desatualizada ({ageLabel(quote, nowSeconds)}); o equivalente pode não refletir o preço atual.</p>}
      <p className="ui-muted">{disclaimer}</p>
    </div>
  );
}
