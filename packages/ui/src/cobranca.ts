import type { Tom } from "./components/primitivos";

export type EstadoCobranca = "cancelada" | "paga" | "pendente" | "vencida";

// "Vencida" é derivado na interface (vencimento < agora); o contrato só registra paga/pagaEm e continua aceitando o pagamento.
// Cancelada é estado final on-chain: não pode ser paga e não conta como pendência.
export function estadoCobranca(cobranca: { paga: boolean; cancelada: boolean; vencimento: bigint }, agoraSegundos: bigint): EstadoCobranca {
  if (cobranca.cancelada) return "cancelada";
  if (cobranca.paga) return "paga";
  return cobranca.vencimento < agoraSegundos ? "vencida" : "pendente";
}

export const rotulosEstadoCobranca: Record<EstadoCobranca, { rotulo: string; tom: Tom }> = {
  cancelada: { rotulo: "Cancelada", tom: "neutro" },
  paga: { rotulo: "Paga", tom: "sucesso" },
  pendente: { rotulo: "Em aberto", tom: "info" },
  vencida: { rotulo: "Vencida", tom: "perigo" }
};

// Cobrança que ainda espera pagamento (em aberto ou vencida); canceladas e pagas ficam de fora.
export function isCobrancaEmAberto(cobranca: { paga: boolean; cancelada: boolean }): boolean {
  return !cobranca.paga && !cobranca.cancelada;
}

export function agoraSegundos(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}
