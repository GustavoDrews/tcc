import { parseUnits } from "viem";

// Cotação ETH/BRL apenas informativa: não define o valor devido (sempre amountWei on-chain) e nunca é registrada on-chain.
// Endpoint público sem chave (limite por IP); a consulta não leva carteira, cobrança nem consumo.
export const ETH_BRL_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full";
export const QUOTE_SOURCE = "CoinGecko";
export const REFRESH_MS = 5 * 60_000;
export const TIMEOUT_MS = 8_000;
// Idade medida pelo last_updated_at da fonte, não pela chegada da resposta.
export const STALE_AFTER_S = 15n * 60n;
export const UNAVAILABLE_AFTER_S = 60n * 60n;
const FUTURE_TOLERANCE_S = 5 * 60;

// Preço com 8 casas fixas (R$ × 10^8) para converter wei sem ponto flutuante.
const PRICE_DECIMALS = 8;
const WEI_PRICE_PER_CENTAVO = 10n ** 24n; // 10^18 (wei/ETH) × 10^8 (preço) ÷ 10^2 (centavos/R$)

export interface EthBrlQuote {
  priceBrlE8: bigint;
  sourceUpdatedAt: bigint; // segundos UNIX informados pela fonte
  fetchedAt: bigint; // segundos UNIX da consulta no navegador
  source: typeof QUOTE_SOURCE;
}

export type QuoteStatus = "loading" | "fresh" | "stale" | "unavailable";
export type QuoteErrorKind = "http" | "rate-limit" | "timeout" | "network" | "invalid";

export class QuoteError extends Error {
  constructor(readonly kind: QuoteErrorKind, message: string) {
    super(message);
    this.name = "QuoteError";
  }
}

/**
 * Valida a resposta do CoinGecko e converte o preço para inteiro com 8 casas, sem ponto flutuante.
 * @throws QuoteError `invalid` para preço ou horário ausente, inválido ou no futuro.
 */
export function parseQuote(json: unknown, nowMs: number): EthBrlQuote {
  const entry = (json as { ethereum?: { brl?: unknown; last_updated_at?: unknown } } | null)?.ethereum;
  const price = entry?.brl;
  const updatedAt = entry?.last_updated_at;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || /e/i.test(String(price))) {
    throw new QuoteError("invalid", "Preço ETH/BRL ausente ou inválido na resposta.");
  }
  const nowS = Math.floor(nowMs / 1000);
  if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt <= 0 || updatedAt > nowS + FUTURE_TOLERANCE_S) {
    throw new QuoteError("invalid", "Horário da cotação ausente ou inválido na resposta.");
  }
  // Sem notação exponencial, o menor preço possível (0.000001) ainda cabe nas 8 casas.
  return { priceBrlE8: parseUnits(String(price), PRICE_DECIMALS), sourceUpdatedAt: BigInt(updatedAt), fetchedAt: BigInt(nowS), source: QUOTE_SOURCE };
}

export interface FetchQuoteOptions {
  url?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

/** Consulta a cotação ETH/BRL (só informativa). @throws QuoteError classificado por tipo de falha. */
export async function fetchEthBrlQuote({ url = ETH_BRL_URL, fetch: doFetch = fetch, timeoutMs = TIMEOUT_MS, now = Date.now }: FetchQuoteOptions = {}): Promise<EthBrlQuote> {
  let response: Response;
  try {
    response = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new QuoteError("timeout", "A consulta da cotação excedeu o tempo limite.");
    }
    throw new QuoteError("network", "Falha de rede ao consultar a cotação.");
  }
  if (response.status === 429) throw new QuoteError("rate-limit", "Limite de consultas do provedor de cotação atingido.");
  if (!response.ok) throw new QuoteError("http", `Provedor de cotação respondeu HTTP ${response.status}.`);
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new QuoteError("invalid", "Resposta da cotação não é JSON válido.");
  }
  return parseQuote(json, now());
}

export function quoteAgeSeconds(quote: EthBrlQuote, nowS: bigint): bigint {
  return nowS > quote.sourceUpdatedAt ? nowS - quote.sourceUpdatedAt : 0n;
}

/** `fresh` até 15 min, `stale` até 1 h e `unavailable` depois disso (idade pelo horário da fonte). */
export function quoteStatus(quote: EthBrlQuote | null, nowS: bigint): Exclude<QuoteStatus, "loading"> {
  if (!quote) return "unavailable";
  const age = quoteAgeSeconds(quote, nowS);
  if (age > UNAVAILABLE_AFTER_S) return "unavailable";
  return age > STALE_AFTER_S ? "stale" : "fresh";
}

// equivalenteBRL = (amountWei / 10^18) × preço, arredondado half-up para centavos só no final.
export function weiToCentavos(amountWei: bigint, priceBrlE8: bigint): bigint {
  return (amountWei * priceBrlE8 + WEI_PRICE_PER_CENTAVO / 2n) / WEI_PRICE_PER_CENTAVO;
}

export function formatBrl(centavos: bigint): string {
  const negative = centavos < 0n;
  const absolute = negative ? -centavos : centavos;
  const reais = (absolute / 100n).toLocaleString("pt-BR");
  const cents = (absolute % 100n).toString().padStart(2, "0");
  return `${negative ? "−" : ""}R$ ${reais},${cents}`;
}

// Valores da demonstração (milhares de wei) arredondam a zero: "< R$ 0,01" evita sugerir que a cobrança é gratuita.
export function formatBrlEquivalent(amountWei: bigint, quote: EthBrlQuote): string {
  const centavos = weiToCentavos(amountWei, quote.priceBrlE8);
  return centavos === 0n && amountWei > 0n ? "< R$ 0,01" : formatBrl(centavos);
}

// Referência de tarifa residencial usada pelo assistente da distribuidora (só sugere; o contrato guarda wei/Wh).
export const REFERENCE_TARIFF_BRL_PER_KWH = "0,98";

// Valor em reais digitado ("0,98", "1.5") → R$ × 10^8; null se inválido ou não positivo.
export function parseBrlInput(text: string): bigint | null {
  const normalized = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,8})?$/.test(normalized)) return null;
  const value = parseUnits(normalized, PRICE_DECIMALS);
  return value > 0n ? value : null;
}

// wei/Wh = (R$/kWh ÷ R$/ETH) × 10^18 wei/ETH ÷ 1000 Wh/kWh, arredondado half-up.
export function brlPerKwhToWeiPerWh(brlPerKwhE8: bigint, priceBrlE8: bigint): bigint {
  const denominator = priceBrlE8 * 1000n;
  return (brlPerKwhE8 * 10n ** 18n + denominator / 2n) / denominator;
}

export function formatQuotePrice(quote: EthBrlQuote): string {
  return formatBrl(weiToCentavos(10n ** 18n, quote.priceBrlE8));
}
