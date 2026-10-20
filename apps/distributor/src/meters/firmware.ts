import type { Firmware } from "@tcc/types/src/index";
import type { Tone } from "@tcc/ui";
import type { Hex } from "viem";
import type { MeterView } from "../blockchain/registry";

export { formatFirmwareVersion, formatReportInterval } from "@tcc/ui";

// Mesma codificação do firmware (ota_version.cpp) e do publish-firmware.py: major * 10000 + minor * 100 + patch.
export function parseFirmwareVersion(text: string): bigint | null {
  const match = /^v?(\d{1,5})\.(\d{1,2})\.(\d{1,2})$/.exec(text.trim());
  if (!match) return null;
  const version = BigInt(match[1]) * 10000n + BigInt(match[2]) * 100n + BigInt(match[3]);
  return version === 0n ? null : version;
}

export function parseFirmwareHash(text: string): Hex | null {
  const hex = text.trim().toLowerCase().replace(/^0x/, "");
  return /^[0-9a-f]{64}$/.test(hex) && !/^0+$/.test(hex) ? `0x${hex}` : null;
}

// O pacote só é lido localmente: nada é enviado, apenas a impressão digital (SHA-256) vai para o contrato.
export async function sha256OfFile(file: Blob): Promise<Hex> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return `0x${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

// Mesmo limite de EnergyRegistry.MAX_DESCRIPTION_LENGTH, medido em bytes UTF-8 como no contrato.
export const MAX_DESCRIPTION_BYTES = 160;

export function descriptionBytes(text: string): number {
  return new TextEncoder().encode(text.trim()).length;
}

export interface FirmwareDraft {
  version: string;
  hash: string;
  securityVersion: string;
  description: string;
}

export const emptyFirmwareDraft: FirmwareDraft = { version: "", hash: "", securityVersion: "1", description: "" };

export type FirmwareDraftErrors = Partial<Record<keyof FirmwareDraft, string>>;

export function validateFirmwareDraft(draft: FirmwareDraft, catalog: readonly Firmware[]): FirmwareDraftErrors {
  const errors: FirmwareDraftErrors = {};
  const version = parseFirmwareVersion(draft.version);
  if (version === null) errors.version = "Informe a versão no formato 1.2.3 (cada parte após o primeiro ponto vai até 99).";
  else if (catalog.some((firmware) => firmware.version === version)) errors.version = "Esta versão já está no catálogo. Use um novo número de versão.";
  if (!parseFirmwareHash(draft.hash)) errors.hash = "Selecione o pacote de firmware ou informe a impressão digital SHA-256 (64 caracteres hexadecimais).";
  if (!/^\d{1,9}$/.test(draft.securityVersion.trim()) || BigInt(draft.securityVersion.trim()) === 0n) {
    errors.securityVersion = "Informe um número inteiro maior que zero.";
  }
  const bytes = descriptionBytes(draft.description);
  if (bytes === 0) errors.description = "Descreva o que muda nesta versão; o cliente lê este texto antes de aprovar.";
  else if (bytes > MAX_DESCRIPTION_BYTES) errors.description = `Use no máximo ${MAX_DESCRIPTION_BYTES} caracteres (acentos contam em dobro).`;
  return errors;
}

// Mesmos limites de EnergyRegistry; 0 devolve o período padrão do medidor.
export const MIN_REPORT_INTERVAL_SECONDS = 60n;
export const MAX_REPORT_INTERVAL_SECONDS = 7n * 86_400n;

export function parseReportIntervalMinutes(text: string): bigint | null {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed === "0") return 0n;
  if (!/^\d{1,6}$/.test(trimmed)) return null;
  const seconds = BigInt(trimmed) * 60n;
  return seconds >= MIN_REPORT_INTERVAL_SECONDS && seconds <= MAX_REPORT_INTERVAL_SECONDS ? seconds : null;
}

export type UpdateState =
  | { kind: "unassigned" }
  | { kind: "awaiting-customer"; version: bigint }
  | { kind: "security-notice"; version: bigint; enforceableAt: bigint }
  | { kind: "security-ready"; version: bigint }
  | { kind: "installing" }
  | { kind: "updated" }
  | { kind: "unknown" };

export const updateStateLabels: Record<UpdateState["kind"], string> = {
  unassigned: "Sem versão definida",
  "awaiting-customer": "Aguardando aprovação do cliente",
  "security-notice": "Atualização de segurança em aviso",
  "security-ready": "Atualização de segurança liberada",
  installing: "Atualização em andamento",
  updated: "Atualizado",
  unknown: "Aguardando primeiro contato"
};

export const updateStateTones: Record<UpdateState["kind"], Tone> = {
  unassigned: "danger",
  "awaiting-customer": "info",
  "security-notice": "warning",
  "security-ready": "warning",
  installing: "info",
  updated: "success",
  unknown: "neutral"
};

// Proposta pendente tem prioridade; sem ela, compara a versão vigente com a informada pelo medidor ao Oracle.
export function updateState(
  view: Pick<MeterView, "meter" | "runningFirmwareVersion" | "firmwareProposal">,
  nowSeconds: bigint
): UpdateState {
  const proposal = view.firmwareProposal;
  if (proposal.version !== 0n) {
    if (proposal.enforceableAt === 0n) return { kind: "awaiting-customer", version: proposal.version };
    if (nowSeconds < proposal.enforceableAt) return { kind: "security-notice", version: proposal.version, enforceableAt: proposal.enforceableAt };
    return { kind: "security-ready", version: proposal.version };
  }
  if (view.meter.firmwareVersion === 0n) return { kind: "unassigned" };
  if (view.runningFirmwareVersion === 0n) return { kind: "unknown" };
  return view.runningFirmwareVersion === view.meter.firmwareVersion ? { kind: "updated" } : { kind: "installing" };
}
