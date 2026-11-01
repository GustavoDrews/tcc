import type { FiltroTabela } from "@tcc/ui";
import type { VisaoMedidor } from "../blockchain/registro";
import { formatarVersaoFirmware } from "./firmware";

// Filtros de medidores aplicados localmente sobre o retrato já carregado: nenhum filtro consulta o contrato.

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
