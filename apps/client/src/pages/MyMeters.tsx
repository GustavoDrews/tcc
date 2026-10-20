import { Gauge } from "lucide-react";
import { Badge, EmptyState, KeyValueList, PageHeader, Section, bytes32ToText, formatBytes32, formatDate, formatFirmwareVersion, formatKwh, formatMilli, formatReportInterval } from "@tcc/ui";
import type { CustomerMeterView } from "../blockchain/registry";

export function MyMeters({ meters }: { meters: CustomerMeterView[] }) {
  return (
    <>
      <PageHeader description="Dados do seu medidor e leituras recentes." title="Medidor" />
      {meters.length === 0 && (
        <Section><EmptyState icon={<Gauge size={20} />} title="Nenhum medidor associado a esta carteira" /></Section>
      )}
      {meters.map(({ meter, readings, reportIntervalSeconds, runningFirmwareVersion }) => {
        const latest = readings.at(-1);
        return (
          <Section
            actions={<Badge tone={meter.active ? "success" : "neutral"}>{meter.active ? "Ativo" : "Inativo"}</Badge>}
            key={meter.id.toString()}
            title={`Medidor #${meter.id.toString()} · ${bytes32ToText(meter.deviceId) ?? formatBytes32(meter.deviceId)}`}
          >
            <KeyValueList
              items={[
                { label: "Contador acumulado", value: latest ? formatKwh(latest.energyWh) : "—" },
                { label: "Última leitura", value: latest ? formatDate(latest.timestamp) : "Sem leitura" },
                { label: "Leituras registradas", value: readings.length },
                { label: "Nº da última leitura", value: meter.lastSequence.toString() },
                { label: "Violação", value: meter.tamperDetected ? "Detectada" : "Não detectada" },
                { label: "Versão do software", value: meter.firmwareVersion ? formatFirmwareVersion(meter.firmwareVersion) : "Não definida" },
                { label: "Versão em uso no medidor", value: runningFirmwareVersion ? formatFirmwareVersion(runningFirmwareVersion) : "Ainda não informada" },
                { label: "Envio de leituras", value: formatReportInterval(reportIntervalSeconds) }
              ]}
            />
            {readings.length > 0 && (
              <>
                <h3 className="subheading">Leituras recentes</h3>
                <div className="ui-table-scroll">
                  <table className="ui-table ui-table-compact">
                    <thead><tr><th>Horário</th><th className="ui-align-end">Contador</th><th className="ui-align-end ui-col-low">Potência</th><th className="ui-align-end ui-col-low">Tensão</th><th className="ui-col-low">Código de autenticação</th></tr></thead>
                    <tbody>
                      {readings.slice().reverse().slice(0, 10).map((reading) => (
                        <tr key={reading.sequence.toString()}>
                          <td>{formatDate(reading.timestamp)}</td>
                          <td className="ui-align-end">{formatKwh(reading.energyWh)}</td>
                          <td className="ui-align-end ui-col-low">{formatMilli(reading.activePowerMw, "W")}</td>
                          <td className="ui-align-end ui-col-low">{formatMilli(reading.voltageMv, "V")}</td>
                          <td className="ui-col-low"><code>{formatBytes32(reading.dataHash)}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Section>
        );
      })}
    </>
  );
}
