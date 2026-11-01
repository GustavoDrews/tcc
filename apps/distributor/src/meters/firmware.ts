export { formatarVersaoFirmware } from "@tcc/ui";

// Codificação on-chain da versão informativa do firmware: major * 10000 + minor * 100 + patch.
export function lerVersaoFirmware(texto: string): bigint | null {
  const correspondencia = /^v?(\d{1,5})\.(\d{1,2})\.(\d{1,2})$/.exec(texto.trim());
  if (!correspondencia) return null;
  const versao = BigInt(correspondencia[1]) * 10000n + BigInt(correspondencia[2]) * 100n + BigInt(correspondencia[3]);
  return versao === 0n ? null : versao;
}
