import type { MeterView } from "../blockchain/registry";

export type MeterIssue = "inactive" | "awaiting-enrollment";

export interface MeterStatus {
  // Operacional = o medidor consegue ter leituras aceitas (Oracle + recordReading) neste momento.
  operational: boolean;
  issues: MeterIssue[];
  billable: boolean;
  tamper: boolean;
}

export const issueLabels: Record<MeterIssue, string> = {
  inactive: "Inativo",
  "awaiting-enrollment": "Aguardando ativação do dispositivo"
};

export const issueExplanations: Record<MeterIssue, string> = {
  inactive: "Medidores inativos não aceitam novas leituras.",
  "awaiting-enrollment": "O dispositivo ainda não foi ativado; suas leituras são recusadas até a ativação."
};

// Dica da coluna Status (Medidores e Dispositivos): o que cada rótulo de statusSummary significa.
export const statusInfo = "Operacional: leituras aceitas. Aguardando ativação: sem chave registrada, leituras recusadas. Inativo: desativado. Violação detectada: aguarda vistoria.";

const ZERO_KEY = `0x${"0".repeat(64)}`;

// Espelha as condições de recordReading (medidor ativo) e do Oracle (publicKey provisionada).
export function meterStatus({ meter, customer }: Pick<MeterView, "meter" | "customer">): MeterStatus {
  const issues: MeterIssue[] = [];
  if (!meter.active) issues.push("inactive");
  if (meter.publicKey.toLowerCase() === ZERO_KEY) issues.push("awaiting-enrollment");
  return {
    operational: issues.length === 0,
    issues,
    billable: customer !== null,
    tamper: meter.tamperDetected
  };
}

export function statusSummary(status: MeterStatus): { label: string; tone: "success" | "warning" | "danger" | "neutral" } {
  if (status.tamper) return { label: "Violação detectada", tone: "danger" };
  if (status.operational) return { label: "Operacional", tone: "success" };
  if (status.issues.includes("inactive")) return { label: "Inativo", tone: "neutral" };
  return { label: "Aguardando ativação", tone: "warning" };
}
