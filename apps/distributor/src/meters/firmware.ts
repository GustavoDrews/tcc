export { formatFirmwareVersion } from "@tcc/ui";

// Codificação on-chain da versão informativa do firmware: major * 10000 + minor * 100 + patch.
export function parseFirmwareVersion(text: string): bigint | null {
  const match = /^v?(\d{1,5})\.(\d{1,2})\.(\d{1,2})$/.exec(text.trim());
  if (!match) return null;
  const version = BigInt(match[1]) * 10000n + BigInt(match[2]) * 100n + BigInt(match[3]);
  return version === 0n ? null : version;
}
