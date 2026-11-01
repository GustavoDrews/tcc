import { FileSpreadsheet } from "lucide-react";
import { Botao } from "./Botao";
import { nomeArquivoCsv, baixarCsv, paraCsv, type ColunaCsv } from "../csv";

export interface ExportacaoCsv<Linha> {
  // Base do nome do arquivo, sem data nem extensão (ex.: "lumen-cobrancas").
  nomeArquivo: string;
  colunas: ColunaCsv<Linha>[];
}

/** Gera o CSV das linhas recebidas no próprio navegador; nenhuma consulta é feita para exportar. */
export function BotaoExportar<Linha>({ linhas, config, disabled }: { linhas: readonly Linha[]; config: ExportacaoCsv<Linha>; disabled?: boolean }) {
  return (
    <Botao
      disabled={disabled || linhas.length === 0}
      icone={<FileSpreadsheet aria-hidden size={15} />}
      onClick={() => baixarCsv(nomeArquivoCsv(config.nomeArquivo), paraCsv(linhas, config.colunas))}
      size="sm"
      title="Baixa um arquivo CSV que abre no Excel"
    >
      Exportar para Excel
    </Botao>
  );
}
