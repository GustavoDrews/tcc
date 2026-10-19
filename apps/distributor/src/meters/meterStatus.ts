import type { MeterView } from "../blockchain/registry";

export type MeterIssue = "inactive" | "no-firmware" | "firmware-revoked" | "awaiting-enrollment";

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
  "firmware-revoked": "Firmware revogado",
  "awaiting-enrollment": "Aguardando enrollment do dispositivo"
};

export const issueExplanations: Record<MeterIssue, string> = {
  inactive: "O contrato rejeita leituras de medidores inativos (MeterInactive).",
  "no-firmware": "Sem firmware autorizado, recordReading reverte com FirmwareNotAuthorized: o medidor não aceita leituras.",
  "firmware-revoked": "A versão atribuída foi revogada; recordReading reverte até que uma versão autorizada seja atribuída.",
  "awaiting-enrollment": "A chave pública Ed25519 ainda não foi provisionada pelo Oracle; leituras do dispositivo são recusadas."
};

const ZERO_KEY = `0x${"0".repeat(64)}`;

// Espelha as condições de recordReading (ativo, firmware autorizado) e do Oracle (publicKey provisionada).
export function meterStatus({ meter, firmware, customer }: Pick<MeterView, "meter" | "firmware" | "customer">): MeterStatus {
  const issues: MeterIssue[] = [];
  if (!meter.active) issues.push("inactive");
  if (meter.firmwareVersion === 0n || !firmware) issues.push("no-firmware");
  else if (!firmware.authorized) issues.push("firmware-revoked");
  if (meter.publicKey.toLowerCase() === ZERO_KEY) issues.push("awaiting-enrollment");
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
  if (status.tamper) return { label: "Tamper detectado", tone: "danger" };
  if (status.operational) return { label: "Operacional", tone: "success" };
  if (status.issues.includes("inactive")) return { label: "Inativo", tone: "neutral" };
  if (needsConfiguration(status)) return { label: "Pendente de configuração", tone: "warning" };
  return { label: "Aguardando enrollment", tone: "warning" };
}
