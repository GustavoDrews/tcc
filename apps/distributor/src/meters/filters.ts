import type { TableFilter } from "@tcc/ui";
import type { MeterView } from "../blockchain/registry";
import { formatFirmwareVersion } from "./firmware";
import { meterStatus, statusSummary } from "./meterStatus";

// Filtros de medidores aplicados localmente sobre o snapshot já carregado: nenhum filtro consulta o contrato.

const statusLabels = ["Operacional", "Aguardando ativação", "Pendente de configuração", "Inativo", "Violação detectada", "Software divergente"];

export const meterStatusFilter: TableFilter<MeterView> = {
  label: "Status",
  options: statusLabels.map((label) => ({ value: label, label })),
  predicate: (view, value) => statusSummary(meterStatus(view)).label === value
};

const provisioned = (view: MeterView) => !/^0x0+$/.test(view.meter.publicKey);

export const enrollmentFilter: TableFilter<MeterView> = {
  label: "Ativação",
  options: [{ value: "done", label: "Chave registrada" }, { value: "waiting", label: "Aguardando ativação" }],
  predicate: (view, value) => provisioned(view) === (value === "done")
};

/** Versão vigente: só as versões presentes nos medidores, mais "Não definida" (0). */
export function firmwareVersionFilter(meters: readonly MeterView[]): TableFilter<MeterView> {
  const versions = [...new Set(meters.map((view) => view.meter.firmwareVersion))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    label: "Versão vigente",
    options: versions.map((version) => ({ value: version.toString(), label: version === 0n ? "Não definida" : formatFirmwareVersion(version) })),
    predicate: (view, value) => view.meter.firmwareVersion.toString() === value
  };
}

export type RunningMatch = "same" | "different" | "unknown";

export function runningMatch(view: MeterView): RunningMatch {
  if (view.runningFirmwareVersion === 0n) return "unknown";
  return view.runningFirmwareVersion === view.meter.firmwareVersion ? "same" : "different";
}

export const runningFilter: TableFilter<MeterView> = {
  label: "Em execução",
  options: [
    { value: "same", label: "Igual à vigente" },
    { value: "different", label: "Diferente da vigente" },
    { value: "unknown", label: "Não informada" }
  ],
  predicate: (view, value) => runningMatch(view) === value
};

export const customerFilter: TableFilter<MeterView> = {
  label: "Cliente",
  options: [{ value: "with", label: "Com cliente" }, { value: "without", label: "Sem cliente" }],
  predicate: (view, value) => (view.customer !== null) === (value === "with")
};
