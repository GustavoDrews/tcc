import type { VisaoMedidor } from "../blockchain/registro";

export type PendenciaMedidor = "inativo" | "aguardando-ativacao";

export interface EstadoMedidor {
  // Operacional = o medidor consegue ter leituras aceitas (Oracle + registrarLeitura) neste momento.
  operacional: boolean;
  pendencias: PendenciaMedidor[];
  cobravel: boolean;
  violacao: boolean;
}

export const rotulosPendencia: Record<PendenciaMedidor, string> = {
  inativo: "Inativo",
  "aguardando-ativacao": "Aguardando ativação do dispositivo"
};

export const explicacoesPendencia: Record<PendenciaMedidor, string> = {
  inativo: "Medidores inativos não aceitam novas leituras.",
  "aguardando-ativacao": "O dispositivo ainda não foi ativado; suas leituras são recusadas até a ativação."
};

// Dica da coluna Status (Medidores e Dispositivos): o que cada rótulo de resumoEstado significa.
export const infoEstado = "Operacional: leituras aceitas. Aguardando ativação: sem chave registrada, leituras recusadas. Inativo: desativado. Violação detectada: aguarda vistoria.";

const CHAVE_ZERO = `0x${"0".repeat(64)}`;

// Espelha as condições de registrarLeitura (medidor ativo) e do Oracle (chavePublica provisionada).
export function estadoMedidor({ medidor, cliente }: Pick<VisaoMedidor, "medidor" | "cliente">): EstadoMedidor {
  const pendencias: PendenciaMedidor[] = [];
  if (!medidor.ativo) pendencias.push("inativo");
  if (medidor.chavePublica.toLowerCase() === CHAVE_ZERO) pendencias.push("aguardando-ativacao");
  return {
    operacional: pendencias.length === 0,
    pendencias,
    cobravel: cliente !== null,
    violacao: medidor.violacaoDetectada
  };
}

export function resumoEstado(status: EstadoMedidor): { rotulo: string; tom: "sucesso" | "alerta" | "perigo" | "neutro" } {
  if (status.violacao) return { rotulo: "Violação detectada", tom: "perigo" };
  if (status.operacional) return { rotulo: "Operacional", tom: "sucesso" };
  if (status.pendencias.includes("inativo")) return { rotulo: "Inativo", tom: "neutro" };
  return { rotulo: "Aguardando ativação", tom: "alerta" };
}
