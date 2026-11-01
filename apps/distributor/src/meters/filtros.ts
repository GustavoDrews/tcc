import type { FiltroTabela } from "@tcc/ui";
import type { VisaoMedidor } from "../blockchain/registro";
import { formatarVersaoFirmware } from "./firmware";
import { estadoMedidor, resumoEstado } from "./estadoMedidor";

// Filtros de medidores aplicados localmente sobre o retrato já carregado: nenhum filtro consulta o contrato.

const rotulosSituacao = ["Operacional", "Aguardando ativação", "Inativo", "Violação detectada"];

export const filtroEstadoMedidor: FiltroTabela<VisaoMedidor> = {
  rotulo: "Status",
  opcoes: rotulosSituacao.map((rotulo) => ({ value: rotulo, rotulo })),
  predicado: (visao, valor) => resumoEstado(estadoMedidor(visao)).rotulo === valor
};

const provisionado = (visao: VisaoMedidor) => !/^0x0+$/.test(visao.medidor.chavePublica);

export const filtroAtivacao: FiltroTabela<VisaoMedidor> = {
  rotulo: "Ativação",
  opcoes: [{ value: "registrada", rotulo: "Chave registrada" }, { value: "aguardando", rotulo: "Aguardando ativação" }],
  predicado: (visao, valor) => provisionado(visao) === (valor === "registrada")
};

/** Versão informada no cadastro: só as versões presentes nos medidores. */
export function filtroVersaoFirmware(medidores: readonly VisaoMedidor[]): FiltroTabela<VisaoMedidor> {
  const versoes = [...new Set(medidores.map((visao) => visao.medidor.versaoFirmware))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    rotulo: "Versão do firmware",
    opcoes: versoes.map((versao) => ({ value: versao.toString(), rotulo: versao === 0n ? "Não informada" : formatarVersaoFirmware(versao) })),
    predicado: (visao, valor) => visao.medidor.versaoFirmware.toString() === valor
  };
}

export const filtroCliente: FiltroTabela<VisaoMedidor> = {
  rotulo: "Cliente",
  opcoes: [{ value: "with", rotulo: "Com cliente" }, { value: "without", rotulo: "Sem cliente" }],
  predicado: (visao, valor) => (visao.cliente !== null) === (valor === "with")
};
