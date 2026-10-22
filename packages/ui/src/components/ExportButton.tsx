import { FileSpreadsheet } from "lucide-react";
import { Button } from "./Button";
import { csvFileName, downloadCsv, toCsv, type CsvColumn } from "../csv";

export interface CsvExport<Row> {
  // Base do nome do arquivo, sem data nem extensão (ex.: "lumen-cobrancas").
  fileName: string;
  columns: CsvColumn<Row>[];
}

/** Gera o CSV das linhas recebidas no próprio navegador; nenhuma consulta é feita para exportar. */
export function ExportButton<Row>({ rows, config, disabled }: { rows: readonly Row[]; config: CsvExport<Row>; disabled?: boolean }) {
  return (
    <Button
      disabled={disabled || rows.length === 0}
      icon={<FileSpreadsheet aria-hidden size={15} />}
      onClick={() => downloadCsv(csvFileName(config.fileName), toCsv(rows, config.columns))}
      size="sm"
      title="Baixa um arquivo CSV que abre no Excel"
    >
      Exportar para Excel
    </Button>
  );
}
