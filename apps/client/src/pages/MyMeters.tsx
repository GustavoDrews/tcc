import { Gauge } from "lucide-react";
import type { Hex } from "viem";
import { Badge, CopyButton, EmptyState, KeyValueList, Notice, PageHeader, Section, bytes32ToText, formatBytes32, formatDate, formatFirmwareVersion, formatKwh, formatMilli, formatReportInterval, type Tone } from "@tcc/ui";
import type { CustomerMeterView } from "../blockchain/registry";

export type RunningCodeStatus = "match" | "divergent" | "not-informed" | "not-reported";

// A divergência é decidida pelo contrato (isRunningFirmwareDivergent); aqui só se escolhe o rótulo.
export function runningCodeStatus(view: Pick<CustomerMeterView, "runningFirmwareVersion" | "runningFirmwareHash" | "runningFirmwareDivergent">): RunningCodeStatus {
  if (view.runningFirmwareVersion === 0n) return "not-reported";
  if (view.runningFirmwareDivergent) return "divergent";
  return /^0x0+$/.test(view.runningFirmwareHash) ? "not-informed" : "match";
}

const runningCodeLabels: Record<RunningCodeStatus, { label: string; tone: Tone }> = {
  match: { label: "Confere com o publicado", tone: "success" },
  divergent: { label: "Diferente do publicado", tone: "danger" },
  "not-informed": { label: "Não informado pelo medidor", tone: "neutral" },
  "not-reported": { label: "Ainda não informado", tone: "neutral" }
};

function code(value: Hex) {
  return <><code title={value}>{formatBytes32(value)}</code> <CopyButton label="Copiar" value={value} /></>;
}

export function MyMeters({ meters }: { meters: CustomerMeterView[] }) {
  return (
    <>
      <PageHeader description="Dados do seu medidor e leituras recentes." title="Medidor" />
      {meters.length === 0 && (
        <Section><EmptyState icon={<Gauge size={20} />} title="Nenhum medidor associado a esta carteira" /></Section>
      )}
      {meters.map((view) => {
        const { meter, readings, reportIntervalSeconds, runningFirmwareVersion, runningFirmwareHash, runningFirmware } = view;
        const latest = readings.at(-1);
        const codeStatus = runningCodeStatus(view);
        return (
          <Section
            actions={<Badge tone={meter.active ? "success" : "neutral"}>{meter.active ? "Ativo" : "Inativo"}</Badge>}
            key={meter.id.toString()}
            title={`Medidor #${meter.id.toString()} · ${bytes32ToText(meter.deviceId) ?? formatBytes32(meter.deviceId)}`}
          >
            {codeStatus === "divergent" && (
              <Notice title="Software do medidor diferente do publicado" tone="danger">
                O código que o medidor informou estar executando não é o publicado pela distribuidora para a versão {formatFirmwareVersion(runningFirmwareVersion)}.
                Enquanto isso, o registro recusa as leituras dele. O consumo não se perde: o contador é acumulado e entra na primeira leitura aceita depois.
              </Notice>
            )}
            <KeyValueList
              items={[
                { label: "Contador acumulado", value: latest ? formatKwh(latest.energyWh) : "—" },
                { label: "Última leitura", value: latest ? formatDate(latest.timestamp) : "Sem leitura" },
                { label: "Versão do software", value: meter.firmwareVersion ? formatFirmwareVersion(meter.firmwareVersion) : "Não definida" },
                { label: "Envio de leituras", value: formatReportInterval(reportIntervalSeconds) },
                { label: "Violação", value: meter.tamperDetected ? "Detectada" : "Não detectada" },
                { label: "Código do software", value: <Badge tone={runningCodeLabels[codeStatus].tone}>{runningCodeLabels[codeStatus].label}</Badge> }
              ]}
            />
            {/* Dados de conferência: continuam disponíveis, mas fora do caminho de quem só quer ver o consumo. */}
            <details className="tech-details">
              <summary>Detalhes técnicos</summary>
              <KeyValueList
                items={[
                  { label: "Leituras registradas", value: readings.length },
                  { label: "Nº da última leitura", value: meter.lastSequence.toString() },
                  { label: "Versão em uso no medidor", value: runningFirmwareVersion ? formatFirmwareVersion(runningFirmwareVersion) : "Ainda não informada" },
                  { label: "Código em execução (medido pelo medidor)", value: codeStatus === "match" || codeStatus === "divergent" ? code(runningFirmwareHash) : "Não informado" },
                  { label: "Código publicado da versão", value: runningFirmware ? code(runningFirmware.firmwareHash) : "—" },
                ]}
              />
              <p className="footnote">
                O código é o SHA-256 da imagem do software, calculado pelo próprio medidor. É uma declaração do dispositivo, não uma prova independente:
                sem a inicialização segura (Secure Boot) ativa, um software adulterado poderia informar o código do original.
              </p>
              {readings.length > 0 && (
                <div className="ui-table-scroll">
                  <table className="ui-table ui-table-compact">
                    <caption className="ui-visually-hidden">Códigos de autenticação das leituras recentes</caption>
                    <thead><tr><th>Horário</th><th>Código de autenticação</th></tr></thead>
                    <tbody>
                      {readings.slice().reverse().slice(0, 10).map((reading) => (
                        <tr key={reading.sequence.toString()}>
                          <td className="ui-nowrap">{formatDate(reading.timestamp)}</td>
                          <td><code title={reading.dataHash}>{formatBytes32(reading.dataHash)}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </details>
            {readings.length > 0 && (
              <>
                <h3 className="subheading">Leituras recentes</h3>
                <div className="ui-table-scroll">
                  <table className="ui-table ui-table-compact">
                    <thead><tr><th>Horário</th><th className="ui-align-end">Contador</th><th className="ui-align-end ui-col-low">Potência</th><th className="ui-align-end ui-col-low">Tensão</th></tr></thead>
                    <tbody>
                      {readings.slice().reverse().slice(0, 10).map((reading) => (
                        <tr key={reading.sequence.toString()}>
                          <td className="ui-nowrap">{formatDate(reading.timestamp)}</td>
                          <td className="ui-align-end">{formatKwh(reading.energyWh)}</td>
                          <td className="ui-align-end ui-col-low">{formatMilli(reading.activePowerMw, "W")}</td>
                          <td className="ui-align-end ui-col-low">{formatMilli(reading.voltageMv, "V")}</td>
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
