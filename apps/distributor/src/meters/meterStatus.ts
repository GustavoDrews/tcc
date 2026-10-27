import type { MeterView } from "../blockchain/registry";

export type MeterIssue = "inactive" | "no-firmware" | "firmware-revoked" | "awaiting-enrollment" | "running-firmware-divergent";

export interface MeterStatus {
  // Operacional = o medidor consegue ter leituras aceitas (Oracle + recordReading) neste momento.
  operational: boolean;
  issues: MeterIssue[];
  billable: boolean;
  tamper: boolean;
}

export const issueLabels: Record<MeterIssue, string> = {
  inactive: "Inativo",
  "no-firmware": "Sem firmware atribuído",
  "firmware-revoked": "Firmware suspenso",
  "awaiting-enrollment": "Aguardando ativação do dispositivo",
  "running-firmware-divergent": "Software em execução diferente do publicado"
};

export const issueExplanations: Record<MeterIssue, string> = {
  inactive: "Medidores inativos não aceitam novas leituras.",
  "no-firmware": "Sem uma versão de firmware liberada, o medidor não aceita novas leituras.",
  "firmware-revoked": "A versão vigente foi suspensa; o medidor não aceita leituras até passar para uma versão liberada.",
  "awaiting-enrollment": "O dispositivo ainda não foi ativado; suas leituras são recusadas até a ativação.",
  "running-firmware-divergent":
    "O código (SHA-256) que o medidor informou não é o registrado para a versão em execução. As leituras são recusadas até um relato que confira, por exemplo depois de instalar a build publicada."
};

const ZERO_KEY = `0x${"0".repeat(64)}`;

// Espelha as condições de recordReading (ativo, firmware autorizado, código em execução sem divergência) e do Oracle
// (publicKey provisionada).
export function meterStatus({ meter, firmware, customer, runningFirmwareDivergent }: Pick<MeterView, "meter" | "firmware" | "customer" | "runningFirmwareDivergent">): MeterStatus {
  const issues: MeterIssue[] = [];
  if (!meter.active) issues.push("inactive");
  if (meter.firmwareVersion === 0n || !firmware) issues.push("no-firmware");
  else if (!firmware.authorized) issues.push("firmware-revoked");
  if (meter.publicKey.toLowerCase() === ZERO_KEY) issues.push("awaiting-enrollment");
  if (runningFirmwareDivergent) issues.push("running-firmware-divergent");
  return {
    operational: issues.length === 0,
    issues,
    billable: customer !== null,
    tamper: meter.tamperDetected
  };
}

// Pendente de configuração = falta algo que o operador resolve pela UI (firmware); enrollment depende do dispositivo.
export function needsConfiguration(status: MeterStatus): boolean {
  return status.issues.includes("no-firmware") || status.issues.includes("firmware-revoked");
}

export function statusSummary(status: MeterStatus): { label: string; tone: "success" | "warning" | "danger" | "neutral" } {
  if (status.tamper) return { label: "Violação detectada", tone: "danger" };
  if (status.operational) return { label: "Operacional", tone: "success" };
  if (status.issues.includes("running-firmware-divergent")) return { label: "Software divergente", tone: "danger" };
  if (status.issues.includes("inactive")) return { label: "Inativo", tone: "neutral" };
  if (needsConfiguration(status)) return { label: "Pendente de configuração", tone: "warning" };
  return { label: "Aguardando ativação", tone: "warning" };
}
