import type { Cobranca, Leitura } from "@tcc/types/src/index";
import { isCobrancaEmAberto } from "@tcc/ui";
import type { Address } from "viem";
import { getConsumoWh } from "./config";
import type { CarteiraConectada } from "./carteira";

export interface SegmentoConsumo {
  doIndice: number;
  paraIndice: number;
  de: Leitura;
  ate: Leitura;
  // null quando o contador diminuiu (reset do acumulador); o delta não é inventado.
  consumoWh: bigint | null;
}

export interface ResumoCobranca {
  quantidadePendentes: number;
  quantidadePagas: number;
  totalPendenteWei: bigint;
  totalPagoWei: bigint;
}

export function mesmoEndereco(a: string | undefined | null, b: string | undefined | null): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

export function selecionarIdsMedidoresDoCliente(
  associacoes: ReadonlyArray<{ idMedidor: bigint; cliente: string }>,
  carteira: Address
): bigint[] {
  return associacoes.filter((entrada) => mesmoEndereco(entrada.cliente, carteira)).map((entrada) => entrada.idMedidor);
}

export function selecionarCobrancasDoCliente(cobrancas: readonly Cobranca[], carteira: Address): Cobranca[] {
  return cobrancas.filter((cobranca) => mesmoEndereco(cobranca.cliente, carteira));
}

/** Consumo entre leituras consecutivas; um segmento com contador decrescente fica com `consumoWh = null`. */
export function segmentosConsumo(leituras: readonly Leitura[]): SegmentoConsumo[] {
  const segmentos: SegmentoConsumo[] = [];
  for (let indice = 1; indice < leituras.length; indice += 1) {
    const de = leituras[indice - 1];
    const ate = leituras[indice];
    let consumoWh: bigint | null;
    try {
      consumoWh = getConsumoWh(de.energiaWh, ate.energiaWh);
    } catch {
      consumoWh = null;
    }
    segmentos.push({ doIndice: indice - 1, paraIndice: indice, de, ate, consumoWh });
  }
  return segmentos;
}

export function consumoTotalWh(segmentos: readonly SegmentoConsumo[]): bigint {
  return segmentos.reduce((total, segmento) => total + (segmento.consumoWh ?? 0n), 0n);
}

export function resumirCobrancas(cobrancas: readonly Cobranca[]): ResumoCobranca {
  const resumo: ResumoCobranca = { quantidadePendentes: 0, quantidadePagas: 0, totalPendenteWei: 0n, totalPagoWei: 0n };
  for (const cobranca of cobrancas) {
    // Cancelada pela distribuidora: não é dívida nem pagamento; aparece só no histórico.
    if (cobranca.cancelada) continue;
    if (cobranca.paga) {
      resumo.quantidadePagas += 1;
      resumo.totalPagoWei += cobranca.valorWei;
    } else {
      resumo.quantidadePendentes += 1;
      resumo.totalPendenteWei += cobranca.valorWei;
    }
  }
  return resumo;
}

// Apenas habilita/desabilita o botão; o contrato continua sendo a autoridade do pagamento.
export function podeOferecerPagamento(cobranca: Cobranca, carteira: CarteiraConectada | null, chainId: number): boolean {
  return Boolean(
    carteira && carteira.chainId === chainId && isCobrancaEmAberto(cobranca) && mesmoEndereco(cobranca.cliente, carteira.endereco)
  );
}
