import type { Cobranca, Leitura } from "@tcc/types/src/index";
import type { Address, Hex } from "viem";
import { estadoCobranca, type EstadoCobranca } from "@tcc/ui";
import type { VisaoMedidorCliente } from "../blockchain/registro";

// Segunda via: representação da MESMA cobrança on-chain, montada só com dados já lidos do contrato.
// Não cria transação, não recalcula valores e não altera o período faturado.
export interface ExtratoCobranca {
  idCobranca: bigint;
  idMedidor: bigint;
  idDispositivo: Hex | null;
  cliente: Address;
  inicioPeriodo: bigint;
  fimPeriodo: bigint;
  indiceLeituraInicial: bigint;
  indiceLeituraFinal: bigint;
  // Leituras de borda permitem conferir o consumo: energiaWh final − inicial = consumoWh.
  leituraInicial: Leitura | null;
  leituraFinal: Leitura | null;
  leiturasCoerentes: boolean | null;
  // O latch de violacao não volta: leitura final marcada = violação registrada durante ou antes do período.
  violacaoDetectada: boolean;
  consumoWh: bigint;
  tarifaWeiPorWh: bigint;
  valorWei: bigint;
  vencimento: bigint;
  criadaEm: bigint;
  paga: boolean;
  pagaEm: bigint | null;
  estado: EstadoCobranca;
  enderecoRegistro: Address;
  chainId: number;
  emitidoEm: bigint;
}

export function montarExtrato(
  cobranca: Cobranca,
  medidores: readonly Pick<VisaoMedidorCliente, "medidor" | "leituras">[],
  rede: { enderecoRegistro: Address; chainId: number },
  agoraSegundos: bigint
): ExtratoCobranca {
  const medidor = medidores.find((visao) => visao.medidor.id === cobranca.idMedidor) ?? null;
  const leituraInicial = medidor?.leituras[Number(cobranca.indiceLeituraInicial)] ?? null;
  const leituraFinal = medidor?.leituras[Number(cobranca.indiceLeituraFinal)] ?? null;
  return {
    idCobranca: cobranca.id,
    idMedidor: cobranca.idMedidor,
    idDispositivo: medidor?.medidor.idDispositivo ?? null,
    cliente: cobranca.cliente,
    inicioPeriodo: cobranca.inicioPeriodo,
    fimPeriodo: cobranca.fimPeriodo,
    indiceLeituraInicial: cobranca.indiceLeituraInicial,
    indiceLeituraFinal: cobranca.indiceLeituraFinal,
    leituraInicial,
    leituraFinal,
    leiturasCoerentes: leituraInicial && leituraFinal ? leituraFinal.energiaWh - leituraInicial.energiaWh === cobranca.consumoWh : null,
    violacaoDetectada: leituraFinal?.violacaoDetectada === true,
    consumoWh: cobranca.consumoWh,
    tarifaWeiPorWh: cobranca.tarifaWeiPorWh,
    valorWei: cobranca.valorWei,
    vencimento: cobranca.vencimento,
    criadaEm: cobranca.criadaEm,
    paga: cobranca.paga,
    pagaEm: cobranca.paga ? cobranca.pagaEm : null,
    estado: estadoCobranca(cobranca, agoraSegundos),
    enderecoRegistro: rede.enderecoRegistro,
    chainId: rede.chainId,
    emitidoEm: agoraSegundos
  };
}

export function cobrancaComViolacao(cobranca: Pick<Cobranca, "idMedidor" | "indiceLeituraFinal">, medidores: readonly Pick<VisaoMedidorCliente, "medidor" | "leituras">[]): boolean {
  return medidores.find((visao) => visao.medidor.id === cobranca.idMedidor)?.leituras[Number(cobranca.indiceLeituraFinal)]?.violacaoDetectada === true;
}

// Requisição de pagamento EIP-681: pagarCobranca(idCobranca) com o valor exato da cobrança. Lida por carteiras via QR code.
export function uriPagamento(extrato: Pick<ExtratoCobranca, "enderecoRegistro" | "chainId" | "idCobranca" | "valorWei">): string {
  return `ethereum:${extrato.enderecoRegistro}@${extrato.chainId}/pagarCobranca?uint256=${extrato.idCobranca}&value=${extrato.valorWei}`;
}
