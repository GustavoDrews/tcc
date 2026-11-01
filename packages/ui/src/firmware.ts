// Versão de firmware no contrato: major * 10000 + minor * 100 + patch. É só informativa (campo do cadastro do medidor).
export function formatarVersaoFirmware(versao: bigint): string {
  return `v${versao / 10000n}.${(versao / 100n) % 100n}.${versao % 100n}`;
}
