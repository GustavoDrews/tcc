import { Cpu } from "lucide-react";
import { Badge, DataTable, EmptyState, PageHeader, Section, bytes32ToText, formatBytes32, formatDate, type Column, type CsvExport } from "@tcc/ui";
import type { MeterView } from "../blockchain/registry";
import { formatFirmwareVersion } from "../meters/firmware";
import { enrollmentFilter, firmwareVersionFilter, meterStatusFilter, runningFilter } from "../meters/filters";
import { issueLabels, meterStatus, statusSummary } from "../meters/meterStatus";

interface DevicesProps {
  meters: MeterView[];
}

const columns: Array<Column<MeterView>> = [
  { key: "device", header: "ID do dispositivo", render: ({ meter }) => <code>{bytes32ToText(meter.deviceId) ?? formatBytes32(meter.deviceId)}</code>, sortValue: ({ meter }) => meter.deviceId },
  { key: "meter", header: "Medidor", render: ({ meter }) => `#${meter.id}`, sortValue: ({ meter }) => meter.id },
  { key: "key", header: "Chave de assinatura", priority: "low", render: ({ meter }) => /^0x0+$/.test(meter.publicKey) ? <span className="ui-muted">Aguardando ativação</span> : <code>{formatBytes32(meter.publicKey)}</code> },
  { key: "firmware", header: "Versão vigente", render: ({ firmware }) => firmware ? <>{formatFirmwareVersion(firmware.version)} {!firmware.authorized && <Badge tone="danger">Suspensa</Badge>}</> : <span className="ui-muted">Não definida</span>, sortValue: ({ meter }) => meter.firmwareVersion },
  { key: "running", header: "Em execução", render: ({ runningFirmwareVersion }) => runningFirmwareVersion ? formatFirmwareVersion(runningFirmwareVersion) : <span className="ui-muted">Ainda não informada</span>, sortValue: ({ runningFirmwareVersion }) => runningFirmwareVersion },
  { key: "hash", header: "Impressão digital do firmware", priority: "low", render: ({ firmware }) => firmware ? <code>{formatBytes32(firmware.firmwareHash)}</code> : "—" },
  {
    key: "status",
    header: "Status",
    render: (view) => {
      const status = meterStatus(view);
      const summary = statusSummary(status);
      return <Badge title={status.issues.map((issue) => issueLabels[issue]).join(" · ")} tone={summary.tone}>{summary.label}</Badge>;
    }
  },
  { key: "last", header: "Última leitura", priority: "low", render: ({ readings }) => readings.length ? formatDate(readings[readings.length - 1].timestamp) : <span className="ui-muted">Sem leitura</span> }
];

const deviceId = ({ meter }: MeterView) => bytes32ToText(meter.deviceId) ?? meter.deviceId;
const provisioned = ({ meter }: MeterView) => !/^0x0+$/.test(meter.publicKey);

const devicesExport: CsvExport<MeterView> = {
  fileName: "lumen-dispositivos",
  columns: [
    { header: "Medidor", value: ({ meter }) => meter.id },
    { header: "ID do dispositivo", value: deviceId },
    { header: "Chave de assinatura", value: (view) => (provisioned(view) ? view.meter.publicKey : "Aguardando ativação") },
    { header: "Versão vigente", value: ({ firmware }) => (firmware ? formatFirmwareVersion(firmware.version) : "Não definida") },
    { header: "Versão suspensa", value: ({ firmware }) => (firmware && !firmware.authorized ? "Sim" : "Não") },
    { header: "Em execução", value: ({ runningFirmwareVersion }) => (runningFirmwareVersion ? formatFirmwareVersion(runningFirmwareVersion) : "Não informada") },
    { header: "Impressão digital do firmware", value: ({ firmware }) => firmware?.firmwareHash ?? "" },
    { header: "Status", value: (view) => statusSummary(meterStatus(view)).label },
    { header: "Última leitura", value: ({ readings }) => (readings.length ? formatDate(readings[readings.length - 1].timestamp) : "") }
  ]
};

export function Devices({ meters }: DevicesProps) {
  return (
    <>
      <PageHeader
        description="Identidade e firmware de cada dispositivo. A versão em execução é a informada pelo próprio medidor; atualizações são feitas na página Firmware."
        title="Dispositivos"
      />
      <Section flush>
        <DataTable
          caption="Dispositivos"
          columns={columns}
          empty={<EmptyState icon={<Cpu size={20} />} title="Nenhum dispositivo registrado" />}
          rowKey={({ meter }) => meter.id.toString()}
          exportCsv={devicesExport}
          filters={[meterStatusFilter, enrollmentFilter, firmwareVersionFilter(meters), runningFilter]}
          rows={meters}
          search={{ placeholder: "Buscar ID do dispositivo", text: deviceId }}
        />
      </Section>
    </>
  );
}
