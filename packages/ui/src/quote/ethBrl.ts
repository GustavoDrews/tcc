import { parseUnits } from "viem";

// Cotação ETH/BRL apenas informativa: não define o valor devido (sempre valorWei on-chain) e nunca é registrada on-chain.
// Endpoint público sem chave (limite por IP); a consulta não leva carteira, cobrança nem consumo.
export const URL_ETH_BRL =
  "https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full";
export const FONTE_COTACAO = "CoinGecko";
export const ATUALIZACAO_MS = 5 * 60_000;
export const PRAZO_MS = 8_000;
// Idade medida pelo last_updated_at da fonte, não pela chegada da resposta.
export const DEFASADA_APOS_S = 15n * 60n;
export const INDISPONIVEL_APOS_S = 60n * 60n;
const TOLERANCIA_FUTURO_S = 5 * 60;

// Preço com 8 casas fixas (R$ × 10^8) para converter wei sem ponto flutuante.
const CASAS_DECIMAIS_PRECO = 8;
const PRECO_WEI_POR_CENTAVO = 10n ** 24n; // 10^18 (wei/ETH) × 10^8 (preço) ÷ 10^2 (centavos/R$)

export interface CotacaoEthBrl {
  precoBrlE8: bigint;
  fonteAtualizadaEm: bigint; // segundos UNIX informados pela fonte
  buscadoEm: bigint; // segundos UNIX da consulta no navegador
  fonte: typeof FONTE_COTACAO;
}

export type EstadoCotacao = "carregando" | "atual" | "defasada" | "indisponivel";
export type TipoErroCotacao = "http" | "limite" | "prazo-esgotado" | "rede" | "invalida";

export class ErroCotacao extends Error {
  constructor(readonly tipo: TipoErroCotacao, mensagem: string) {
    super(mensagem);
    this.name = "ErroCotacao";
  }
}

/**
 * Valida a resposta do CoinGecko e converte o preço para inteiro com 8 casas, sem ponto flutuante.
 * @throws ErroCotacao `invalid` para preço ou horário ausente, inválido ou no futuro.
 */
export function lerCotacao(json: unknown, agoraMs: number): CotacaoEthBrl {
  const entrada = (json as { ethereum?: { brl?: unknown; last_updated_at?: unknown } } | null)?.ethereum;
  const preco = entrada?.brl;
  const atualizadoEm = entrada?.last_updated_at;
  if (typeof preco !== "number" || !Number.isFinite(preco) || preco <= 0 || /e/i.test(String(preco))) {
    throw new ErroCotacao("invalida", "Preço ETH/BRL ausente ou inválido na resposta.");
  }
  const agoraS = Math.floor(agoraMs / 1000);
  if (typeof atualizadoEm !== "number" || !Number.isSafeInteger(atualizadoEm) || atualizadoEm <= 0 || atualizadoEm > agoraS + TOLERANCIA_FUTURO_S) {
    throw new ErroCotacao("invalida", "Horário da cotação ausente ou inválido na resposta.");
  }
  // Sem notação exponencial, o menor preço possível (0.000001) ainda cabe nas 8 casas.
  return { precoBrlE8: parseUnits(String(preco), CASAS_DECIMAIS_PRECO), fonteAtualizadaEm: BigInt(atualizadoEm), buscadoEm: BigInt(agoraS), fonte: FONTE_COTACAO };
}

export interface OpcoesBuscaCotacao {
  url?: string;
  fetch?: typeof fetch;
  prazoMs?: number;
  agora?: () => number;
}

/** Consulta a cotação ETH/BRL (só informativa). @throws ErroCotacao classificado por tipo de falha. */
export async function buscarCotacaoEthBrl({ url = URL_ETH_BRL, fetch: buscar = fetch, prazoMs = PRAZO_MS, agora = Date.now }: OpcoesBuscaCotacao = {}): Promise<CotacaoEthBrl> {
  let resposta: Response;
  try {
    resposta = await buscar(url, { signal: AbortSignal.timeout(prazoMs) });
  } catch (erro) {
    if (erro instanceof Error && (erro.name === "TimeoutError" || erro.name === "AbortError")) {
      throw new ErroCotacao("prazo-esgotado", "A consulta da cotação excedeu o tempo limite.");
    }
    throw new ErroCotacao("rede", "Falha de rede ao consultar a cotação.");
  }
  if (resposta.status === 429) throw new ErroCotacao("limite", "Limite de consultas do provedor de cotação atingido.");
  if (!resposta.ok) throw new ErroCotacao("http", `Provedor de cotação respondeu HTTP ${resposta.status}.`);
  let json: unknown;
  try {
    json = await resposta.json();
  } catch {
    throw new ErroCotacao("invalida", "Resposta da cotação não é JSON válido.");
  }
  return lerCotacao(json, agora());
}

export function idadeCotacaoSegundos(cotacao: CotacaoEthBrl, agoraS: bigint): bigint {
  return agoraS > cotacao.fonteAtualizadaEm ? agoraS - cotacao.fonteAtualizadaEm : 0n;
}

/** `fresh` até 15 min, `defasada` até 1 h e `indisponivel` depois disso (idade pelo horário da fonte). */
export function estadoCotacao(cotacao: CotacaoEthBrl | null, agoraS: bigint): Exclude<EstadoCotacao, "carregando"> {
  if (!cotacao) return "indisponivel";
  const idade = idadeCotacaoSegundos(cotacao, agoraS);
  if (idade > INDISPONIVEL_APOS_S) return "indisponivel";
  return idade > DEFASADA_APOS_S ? "defasada" : "atual";
}

// equivalenteBRL = (valorWei / 10^18) × preço, arredondado half-up para centavos só no final.
export function weiParaCentavos(valorWei: bigint, precoBrlE8: bigint): bigint {
  return (valorWei * precoBrlE8 + PRECO_WEI_POR_CENTAVO / 2n) / PRECO_WEI_POR_CENTAVO;
}

export function formatarBrl(centavos: bigint): string {
  const negativo = centavos < 0n;
  const maximo = negativo ? -centavos : centavos;
  const reais = (maximo / 100n).toLocaleString("pt-BR");
  const resto = (maximo % 100n).toString().padStart(2, "0");
  return `${negativo ? "−" : ""}R$ ${reais},${resto}`;
}

// Valores da demonstração (milhares de wei) arredondam a zero: "< R$ 0,01" evita sugerir que a cobrança é gratuita.
export function formatarEquivalenteBrl(valorWei: bigint, cotacao: CotacaoEthBrl): string {
  const centavos = weiParaCentavos(valorWei, cotacao.precoBrlE8);
  return centavos === 0n && valorWei > 0n ? "< R$ 0,01" : formatarBrl(centavos);
}

// Referência de tarifa residencial usada pelo assistente da distribuidora (só sugere; o contrato guarda wei/Wh).
export const TARIFA_REFERENCIA_BRL_POR_KWH = "0,98";

// Valor em reais digitado ("0,98", "1.5") → R$ × 10^8; null se inválido ou não positivo.
export function lerEntradaBrl(texto: string): bigint | null {
  const normalizado = texto.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,8})?$/.test(normalizado)) return null;
  const valor = parseUnits(normalizado, CASAS_DECIMAIS_PRECO);
  return valor > 0n ? valor : null;
}

// wei/Wh = (R$/kWh ÷ R$/ETH) × 10^18 wei/ETH ÷ 1000 Wh/kWh, arredondado half-up.
export function brlPorKwhParaWeiPorWh(brlPorKwhE8: bigint, precoBrlE8: bigint): bigint {
  const denominador = precoBrlE8 * 1000n;
  return (brlPorKwhE8 * 10n ** 18n + denominador / 2n) / denominador;
}

export function formatarPrecoCotacao(cotacao: CotacaoEthBrl): string {
  return formatarBrl(weiParaCentavos(10n ** 18n, cotacao.precoBrlE8));
}
