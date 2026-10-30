import { useState } from "react";
import { Gauge, ShieldAlert } from "lucide-react";
import type { Address } from "viem";
import { Badge, Button, EmptyState, InfoTip, KeyValueList, Notice, PageHeader, Section, bytes32ToText, formatBytes32, formatDate, formatFirmwareVersion, formatKwh, formatMilli } from "@tcc/ui";
import type { CustomerMeterView } from "../blockchain/registry";
import { hasCustomerChange, timeUntil } from "../transfer/transfer";

interface MyMetersProps {
  meters: CustomerMeterView[];
  // Horário do último bloco: o aviso da transferência segue o relógio do registro.
  now: bigint;
  busy: boolean;
  // `newCustomer` é a carteira exibida, que o contrato confere contra a transferência pendente.
  onAcceptTransfer: (meterId: bigint, newCustomer: Address) => void;
}

function TransferCard({ view, now, busy, onAccept }: { view: CustomerMeterView; now: bigint; busy: boolean; onAccept: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="update-card update-card-security">
      <div className="update-card-head">
        <ShieldAlert aria-hidden size={18} />
        <strong>Transferência do medidor para outra carteira</strong>
      </div>
      <KeyValueList
        items={[
          { label: "Nova carteira", value: view.customerChange.customer, mono: true },
          { label: "Proposta em", value: formatDate(view.customerChange.proposedAt) },
          { label: "Vale a partir de", value: formatDate(view.customerChange.effectiveAt) }
        ]}
      />
      <Notice tone="warning">
        A distribuidora propôs passar este medidor para outra carteira. Sem a sua aceitação, a mudança só vale depois do aviso público
        {now < view.customerChange.effectiveAt ? ` (faltam ${timeUntil(view.customerChange.effectiveAt, now)})` : ""}.
        Se você não reconhece a mudança, fale com a distribuidora antes do prazo. Depois dele, as cobranças deste medidor passam a ser
        emitidas para a nova carteira.
      </Notice>
      {confirming ? (
        <div className="confirm-inline">
          <span>Confirmar a transferência? Ela vale assim que a operação for confirmada.</span>
          <Button onClick={() => setConfirming(false)} size="sm" variant="ghost">Voltar</Button>
          <Button disabled={busy} onClick={() => { setConfirming(false); onAccept(); }} size="sm" variant="primary">Confirmar transferência</Button>
        </div>
      ) : (
        <div className="row-actions">
          <Button disabled={busy} onClick={() => setConfirming(true)} variant="primary">Aceitar transferência agora</Button>
        </div>
      )}
    </div>
  );
}

export function MyMeters({ meters, now, busy, onAcceptTransfer }: MyMetersProps) {
  return (
    <>
      <PageHeader description="Dados do seu medidor e leituras recentes." title="Medidor" />
      {meters.length === 0 && (
        <Section><EmptyState icon={<Gauge size={20} />} title="Nenhum medidor associado a esta carteira">A distribuidora precisa associar um medidor à sua carteira.</EmptyState></Section>
      )}
      {meters.map((view) => {
        const { meter, readings } = view;
        const latest = readings.at(-1);
        return (
          <Section
            actions={<Badge tone={meter.active ? "success" : "neutral"}>{meter.active ? "Ativo" : "Inativo"}</Badge>}
            key={meter.id.toString()}
            title={`Medidor #${meter.id.toString()} · ${bytes32ToText(meter.deviceId) ?? formatBytes32(meter.deviceId)}`}
          >
            <KeyValueList
              items={[
                { label: "Contador acumulado", value: latest ? formatKwh(latest.energyWh) : "—", info: "Toda a energia medida desde a instalação. Nunca diminui: o consumo de um período é a diferença entre dois valores do contador." },
                { label: "Última leitura", value: latest ? formatDate(latest.timestamp) : "Sem leitura" },
                { label: "Versão do software", value: meter.firmwareVersion ? formatFirmwareVersion(meter.firmwareVersion) : "Não informada", info: "Versão do programa gravado no medidor, informada pela distribuidora no cadastro. Serve só como referência." },
                { label: "Violação", value: meter.tamperDetected ? "Detectada" : "Não detectada", info: "O medidor avisa se for aberto ou adulterado. Depois de um aviso, a distribuidora precisa vistoriar o equipamento." }
              ]}
            />
            {hasCustomerChange(view) && (
              <TransferCard busy={busy} now={now} onAccept={() => onAcceptTransfer(meter.id, view.customerChange.customer)} view={view} />
            )}
            {/* Dados de conferência: continuam disponíveis, mas fora do caminho de quem só quer ver o consumo. */}
            <details className="tech-details">
              <summary>Detalhes técnicos</summary>
              <KeyValueList
                items={[
                  { label: "Leituras registradas", value: readings.length },
                  { label: "Nº da última leitura", value: meter.lastSequence.toString() },
                ]}
              />
              {readings.length > 0 && (
                <div className="ui-table-scroll">
                  <table className="ui-table ui-table-compact ui-table-responsive">
                    <caption className="ui-visually-hidden">Códigos de autenticação das leituras recentes</caption>
                    <thead><tr><th>Horário</th><th>Código de autenticação <InfoTip label="Código de autenticação">Resumo único de cada leitura gravado no registro. Se qualquer valor da leitura mudasse, o código seria outro.</InfoTip></th></tr></thead>
                    <tbody>
                      {readings.slice().reverse().slice(0, 10).map((reading) => (
                        <tr key={reading.sequence.toString()}>
                          <td className="ui-nowrap" data-label="Horário">{formatDate(reading.timestamp)}</td>
                          <td data-label="Código de autenticação"><code title={reading.dataHash}>{formatBytes32(reading.dataHash)}</code></td>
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
                  <table className="ui-table ui-table-compact ui-table-responsive">
                    <thead><tr><th>Horário</th><th className="ui-align-end">Contador</th><th className="ui-align-end ui-col-low">Potência</th><th className="ui-align-end ui-col-low">Tensão</th></tr></thead>
                    <tbody>
                      {readings.slice().reverse().slice(0, 10).map((reading) => (
                        <tr key={reading.sequence.toString()}>
                          <td className="ui-nowrap" data-label="Horário">{formatDate(reading.timestamp)}</td>
                          <td className="ui-align-end" data-label="Contador">{formatKwh(reading.energyWh)}</td>
                          <td className="ui-align-end ui-col-low" data-label="Potência">{formatMilli(reading.activePowerMw, "W")}</td>
                          <td className="ui-align-end ui-col-low" data-label="Tensão">{formatMilli(reading.voltageMv, "V")}</td>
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
