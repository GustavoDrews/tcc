import type { VisaoMedidorCliente } from "../blockchain/registro";

export function hasTrocaCliente(visao: Pick<VisaoMedidorCliente, "trocaCliente">): boolean {
  return !/^0x0+$/.test(visao.trocaCliente.cliente);
}

export function quantidadeTransferenciasPendentes(medidores: readonly Pick<VisaoMedidorCliente, "trocaCliente">[]): number {
  return medidores.filter(hasTrocaCliente).length;
}

// Tempo restante até o fim do aviso de uma transferência, pelo relógio do registro.
export function tempoAte(alvo: bigint, agora: bigint): string {
  if (alvo <= agora) return "prazo encerrado";
  const restante = alvo - agora;
  const dias = restante / 86_400n;
  const horas = (restante % 86_400n) / 3_600n;
  if (dias > 0n) return `${dias} ${dias === 1n ? "dia" : "dias"}${horas > 0n ? ` e ${horas} h` : ""}`;
  const minutos = (restante % 3_600n) / 60n;
  return horas > 0n ? `${horas} h e ${minutos} min` : `${minutos > 0n ? minutos : 1n} min`;
}
