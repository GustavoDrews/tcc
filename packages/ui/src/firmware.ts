// Versão de firmware no contrato: major * 10000 + minor * 100 + patch (mesma codificação do ESP32 e do servidor OTA).
export function formatFirmwareVersion(version: bigint): string {
  return `v${version / 10000n}.${(version / 100n) % 100n}.${version % 100n}`;
}

// Intervalo de envio das leituras; 0 = padrão do medidor (uma leitura consolidada por dia).
export function formatReportInterval(seconds: bigint): string {
  if (seconds === 0n) return "Padrão do medidor (a cada 24 h)";
  if (seconds % 86_400n === 0n) return seconds === 86_400n ? "A cada 24 h" : `A cada ${seconds / 86_400n} dias`;
  if (seconds % 3_600n === 0n) return `A cada ${seconds / 3_600n} h`;
  if (seconds % 60n === 0n) return `A cada ${seconds / 60n} min`;
  return `A cada ${seconds} s`;
}

// Aviso público antes de uma atualização de segurança poder ser aplicada sem aprovação (SECURITY_UPDATE_NOTICE).
export const SECURITY_UPDATE_NOTICE_DAYS = 7;
