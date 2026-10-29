// Versão de firmware no contrato: major * 10000 + minor * 100 + patch. É só informativa (campo do cadastro do medidor).
export function formatFirmwareVersion(version: bigint): string {
  return `v${version / 10000n}.${(version / 100n) % 100n}.${version % 100n}`;
}
