import { getAddress, isAddress, stringToHex, type Address, type Hash, type Hex } from "viem";
import type { Firmware } from "@tcc/types/src/index";
import { classifyFailure, type ClassifiedFailure } from "../blockchain/errors";
import { registeredMeterId, type RegistryWrite, type WritePhase, type WriteResult } from "../blockchain/registry";

export interface RegistrationDraft {
  deviceId: string;
  deviceIdentity: string;
  firmwareVersion: string;
  customer: string;
}

export const emptyDraft: RegistrationDraft = { deviceId: "", deviceIdentity: "", firmwareVersion: "", customer: "" };

export type DraftErrors = Partial<Record<keyof RegistrationDraft, string>>;

const encoder = new TextEncoder();

function validateBytes32Text(value: string, label: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return `Informe ${label}.`;
  // O contrato grava bytes32: o limite é de 32 bytes UTF-8, não de 32 caracteres.
  const size = encoder.encode(trimmed).length;
  if (size > 32) return `${label[0].toUpperCase()}${label.slice(1)} excede o tamanho máximo (32 caracteres; letras acentuadas ocupam mais espaço).`;
  return undefined;
}

// Mesmo formato exigido pelo Oracle (DEVICE_ID_PATTERN em services/oracle/src/validation.ts): um ID fora dele seria
// recusado no enrollment e no certificado mTLS do medidor.
const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export function encodeBytes32(value: string): Hex {
  return stringToHex(value.trim(), { size: 32 });
}

export function validateIdentification(draft: RegistrationDraft, registeredDeviceIds: readonly Hex[]): DraftErrors {
  const errors: DraftErrors = {};
  const deviceIdError = validateBytes32Text(draft.deviceId, "o ID do dispositivo");
  if (deviceIdError) errors.deviceId = deviceIdError;
  else if (!DEVICE_ID_PATTERN.test(draft.deviceId.trim())) {
    errors.deviceId = "Use de 1 a 32 caracteres: letras, números, ponto, hífen ou sublinhado, começando por letra ou número.";
  } else if (registeredDeviceIds.some((id) => id.toLowerCase() === encodeBytes32(draft.deviceId).toLowerCase())) {
    errors.deviceId = "Já existe um medidor com este ID de dispositivo.";
  }
  const identityError = validateBytes32Text(draft.deviceIdentity, "a identidade do dispositivo");
  if (identityError) errors.deviceIdentity = identityError;
  return errors;
}

export function validateFirmware(draft: RegistrationDraft, authorized: readonly Firmware[]): DraftErrors {
  if (authorized.length === 0) {
    return { firmwareVersion: "Não há versão de firmware autorizada. Sem firmware o medidor não aceita leituras." };
  }
  if (!draft.firmwareVersion) return { firmwareVersion: "Selecione a versão de firmware do medidor." };
  if (!authorized.some((firmware) => firmware.version.toString() === draft.firmwareVersion)) {
    return { firmwareVersion: "A versão selecionada não está autorizada." };
  }
  return {};
}

export function validateCustomer(draft: RegistrationDraft): DraftErrors {
  const customer = draft.customer.trim();
  if (!customer) return {};
  if (!isAddress(customer)) return { customer: "Endereço Ethereum inválido (formato 0x + 40 hexadecimais)." };
  if (/^0x0{40}$/i.test(customer)) return { customer: "O endereço zero não é uma carteira válida." };
  return {};
}

export type StepKey = "register" | "firmware" | "customer";

export type StepStatus =
  | { state: "pending" }
  | { state: "skipped" }
  | { state: "running"; phase: WritePhase["phase"]; hash?: Hash }
  | { state: "confirmed"; hash?: Hash; note?: string }
  | { state: "failed"; failure: ClassifiedFailure };

export interface RegistrationProgress {
  meterId: bigint | null;
  identity: { deviceId: Hex; deviceIdentity: Hex } | null;
  firmwareVersion: bigint;
  customer: Address | null;
  steps: Record<StepKey, StepStatus>;
}

export const stepLabels: Record<StepKey, string> = {
  register: "Registrar medidor",
  firmware: "Definir versão de firmware",
  customer: "Associar cliente"
};

export const stepOrder: StepKey[] = ["register", "firmware", "customer"];

export function planRegistration(draft: RegistrationDraft, resumeMeterId: bigint | null = null): RegistrationProgress {
  const customer = draft.customer.trim() ? getAddress(draft.customer.trim()) : null;
  return {
    meterId: resumeMeterId,
    identity: resumeMeterId === null
      ? { deviceId: encodeBytes32(draft.deviceId), deviceIdentity: encodeBytes32(draft.deviceIdentity) }
      : null,
    firmwareVersion: BigInt(draft.firmwareVersion),
    customer,
    steps: {
      register: resumeMeterId === null ? { state: "pending" } : { state: "confirmed", note: `Medidor #${resumeMeterId} já registrado` },
      firmware: { state: "pending" },
      customer: customer ? { state: "pending" } : { state: "skipped" }
    }
  };
}

export interface RegistrationDeps {
  submit: (action: RegistryWrite, onPhase: (phase: WritePhase) => void) => Promise<WriteResult>;
  // Estado on-chain atual do medidor: permite retomar sem repetir uma etapa que já entrou.
  readMeterState: (meterId: bigint) => Promise<{ firmwareVersion: bigint; customer: Address | null }>;
  findReceipt: (hash: Hash) => Promise<WriteResult["receipt"] | null>;
  onProgress: (progress: RegistrationProgress) => void;
}

export function isRegistrationComplete(progress: RegistrationProgress): boolean {
  return stepOrder.every((key) => ["confirmed", "skipped"].includes(progress.steps[key].state));
}

export function hasRecoverableFailure(progress: RegistrationProgress): boolean {
  return stepOrder.some((key) => {
    const step = progress.steps[key];
    return step.state === "failed" && step.failure.recoverable;
  });
}

// Executa as etapas pendentes em ordem e para na primeira falha: firmware e cliente dependem do meterId do registro.
// Etapas confirmadas nunca são repetidas; registerMeter não é reenviado quando o medidor já existe.
export async function runRegistration(initial: RegistrationProgress, deps: RegistrationDeps): Promise<RegistrationProgress> {
  let progress = initial;
  const update = (key: StepKey, status: StepStatus, meterId = progress.meterId) => {
    progress = { ...progress, meterId, steps: { ...progress.steps, [key]: status } };
    deps.onProgress(progress);
  };

  for (const key of stepOrder) {
    const step = progress.steps[key];
    if (step.state === "confirmed" || step.state === "skipped") continue;

    // Resultado desconhecido: confere o hash anterior antes de qualquer reenvio.
    if (step.state === "failed" && step.failure.kind === "unknown-outcome" && step.failure.hash) {
      const receipt = await deps.findReceipt(step.failure.hash);
      if (receipt?.status === "success") {
        update(key, { state: "confirmed", hash: step.failure.hash }, key === "register" ? registeredMeterId(receipt) : progress.meterId);
        continue;
      }
      if (receipt === null) {
        // Ainda sem receipt: a transação anterior pode entrar depois; não reenviar até haver resposta do nó.
        update(key, { state: "failed", failure: step.failure });
        return progress;
      }
    }

    if (key !== "register" && progress.meterId !== null) {
      const current = await deps.readMeterState(progress.meterId);
      if (key === "firmware" && current.firmwareVersion === progress.firmwareVersion) {
        update(key, { state: "confirmed", note: "Firmware já atribuído" });
        continue;
      }
      if (key === "customer" && current.customer && progress.customer && current.customer.toLowerCase() === progress.customer.toLowerCase()) {
        update(key, { state: "confirmed", note: "Cliente já associado" });
        continue;
      }
    }

    const action = actionFor(key, progress);
    try {
      const result = await deps.submit(action, (phase) => update(key, { state: "running", phase: phase.phase, ...("hash" in phase ? { hash: phase.hash } : {}) }));
      update(key, { state: "confirmed", hash: result.hash }, key === "register" ? registeredMeterId(result.receipt) : progress.meterId);
    } catch (error) {
      update(key, { state: "failed", failure: classifyFailure(error) });
      return progress;
    }
  }
  return progress;
}

function actionFor(key: StepKey, progress: RegistrationProgress): RegistryWrite {
  if (key === "register") {
    if (!progress.identity) throw new Error("Dados de identificação ausentes.");
    return { functionName: "registerMeter", args: [progress.identity.deviceId, progress.identity.deviceIdentity] };
  }
  if (progress.meterId === null) throw new Error("Medidor ainda não registrado.");
  if (key === "firmware") return { functionName: "setMeterFirmware", args: [progress.meterId, progress.firmwareVersion] };
  if (!progress.customer) throw new Error("Cliente não informado.");
  return { functionName: "setMeterCustomer", args: [progress.meterId, progress.customer] };
}
