import { Cpu } from "lucide-react";
import { Badge, DataTable, EmptyState, PageHeader, Section, bytes32ToText, formatBytes32, formatDate, type Column, type CsvExport } from "@tcc/ui";
import type { MeterView } from "../blockchain/registry";
import { formatFirmwareVersion } from "../meters/firmware";
import { enrollmentFilter, firmwareVersionFilter, meterStatusFilter } from "../meters/filters";
import { issueLabels, meterStatus, statusInfo, statusSummary } from "../meters/meterStatus";

interface DevicesProps {
  meters: MeterView[];
}

const columns: Array<Column<MeterView>> = [
  { key: "device", header: "ID do dispositivo", render: ({ meter }) => <code>{bytes32ToText(meter.deviceId) ?? formatBytes32(meter.deviceId)}</code>, sortValue: ({ meter }) => meter.deviceId },
  { key: "meter", header: "Medidor", render: ({ meter }) => `#${meter.id}`, sortValue: ({ meter }) => meter.id },
  { key: "key", header: "Chave de assinatura", info: "Chave pública registrada pelo medidor na ativação. Cada leitura vem assinada e só é aceita se conferir com ela.", priority: "low", render: ({ meter }) => /^0x0+$/.test(meter.publicKey) ? <span className="ui-muted">Aguardando ativação</span> : <code>{formatBytes32(meter.publicKey)}</code> },
  { key: "firmware", header: "Versão do firmware", info: "Informada no cadastro do medidor. É só informativa: não há verificação do programa que o dispositivo executa.", render: ({ meter }) => meter.firmwareVersion ? formatFirmwareVersion(meter.firmwareVersion) : <span className="ui-muted">Não informada</span>, sortValue: ({ meter }) => meter.firmwareVersion },
  {
    key: "status",
    header: "Status",
    info: statusInfo,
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
    { header: "Versão do firmware", value: ({ meter }) => (meter.firmwareVersion ? formatFirmwareVersion(meter.firmwareVersion) : "Não informada") },
    { header: "Status", value: (view) => statusSummary(meterStatus(view)).label },
    { header: "Última leitura", value: ({ readings }) => (readings.length ? formatDate(readings[readings.length - 1].timestamp) : "") }
  ]
};

export function Devices({ meters }: DevicesProps) {
  return (
    <>
      <PageHeader
        description="Identidade, chave de assinatura e versão do firmware de cada dispositivo."
        title="Dispositivos"
      />
      <Section flush>
        <DataTable
          caption="Dispositivos"
          columns={columns}
          empty={<EmptyState icon={<Cpu size={20} />} title="Nenhum dispositivo registrado" />}
          rowKey={({ meter }) => meter.id.toString()}
          exportCsv={devicesExport}
          filters={[meterStatusFilter, enrollmentFilter, firmwareVersionFilter(meters)]}
          rows={meters}
          search={{ placeholder: "Buscar ID do dispositivo", text: deviceId }}
        />
      </Section>
    </>
  );
}
