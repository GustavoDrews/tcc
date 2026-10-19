import { Cpu } from "lucide-react";
import { Badge, DataTable, EmptyState, PageHeader, Section, bytes32ToText, formatBytes32, formatDate, type Column } from "@tcc/ui";
import type { MeterView } from "../blockchain/registry";
import { issueLabels, meterStatus, statusSummary } from "../meters/meterStatus";

interface DevicesProps {
  meters: MeterView[];
}

const columns: Array<Column<MeterView>> = [
  { key: "device", header: "ID do dispositivo", render: ({ meter }) => <code>{bytes32ToText(meter.deviceId) ?? formatBytes32(meter.deviceId)}</code>, sortValue: ({ meter }) => meter.deviceId },
  { key: "meter", header: "Medidor", render: ({ meter }) => `#${meter.id}`, sortValue: ({ meter }) => meter.id },
  { key: "key", header: "Chave de assinatura", priority: "low", render: ({ meter }) => /^0x0+$/.test(meter.publicKey) ? <span className="ui-muted">Não ativada</span> : <code>{formatBytes32(meter.publicKey)}</code> },
  { key: "firmware", header: "Firmware", render: ({ firmware }) => firmware ? <>v{firmware.version.toString()} {!firmware.authorized && <Badge tone="danger">Revogado</Badge>}</> : <span className="ui-muted">Não atribuído</span>, sortValue: ({ meter }) => meter.firmwareVersion },
  { key: "hash", header: "Código do firmware", priority: "low", render: ({ firmware }) => firmware ? <code>{formatBytes32(firmware.firmwareHash)}</code> : "—" },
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

export function Devices({ meters }: DevicesProps) {
  return (
    <>
      <PageHeader
        description="Identidade e firmware autorizado de cada dispositivo. O código do firmware é o cadastrado; o dispositivo ainda não informa a versão em execução."
        title="Dispositivos"
      />
      <Section flush>
        <DataTable
          caption="Dispositivos"
          columns={columns}
          empty={<EmptyState icon={<Cpu size={20} />} title="Nenhum dispositivo registrado" />}
          rowKey={({ meter }) => meter.id.toString()}
          rows={meters}
          search={{ placeholder: "Buscar ID do dispositivo", text: ({ meter }) => bytes32ToText(meter.deviceId) ?? meter.deviceId }}
        />
      </Section>
    </>
  );
}
