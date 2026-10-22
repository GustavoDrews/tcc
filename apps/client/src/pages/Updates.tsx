import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import type { Address } from "viem";
import {
  Badge,
  Button,
  EmptyState,
  KeyValueList,
  Notice,
  PageHeader,
  SECURITY_UPDATE_NOTICE_DAYS,
  Section,
  bytes32ToText,
  formatBytes32,
  formatDate,
  formatFirmwareVersion,
  formatReportInterval
} from "@tcc/ui";
import type { CustomerMeterView, MeterDecision, UpdateEvent } from "../blockchain/registry";
import { hasCustomerChange, hasPendingDecision, timeUntil } from "../updates/updates";

interface UpdatesProps {
  meters: CustomerMeterView[];
  now: bigint;
  busy: boolean;
  // `proposed`: versão, intervalo ou nova carteira exibida, que o contrato confere contra a proposta pendente.
  onDecide: (decision: MeterDecision, meterId: bigint, proposed: bigint | Address) => void;
  loadHistory: (meterId: bigint) => Promise<UpdateEvent[]>;
}

const historyText: Record<UpdateEvent["kind"], (event: UpdateEvent) => string> = {
  proposed: (event) => `A distribuidora propôs a versão ${formatFirmwareVersion(event.value)}${event.security ? " (segurança)" : ""}`,
  approved: (event) => `Você aprovou a versão ${formatFirmwareVersion(event.value)}`,
  rejected: (event) => `Você recusou a versão ${formatFirmwareVersion(event.value)}`,
  enforced: (event) => `Atualização de segurança ${formatFirmwareVersion(event.value)} aplicada após o aviso`,
  "interval-proposed": (event) => `A distribuidora propôs enviar leituras ${formatReportInterval(event.value).toLowerCase()}`,
  "interval-approved": (event) => `Você aprovou: ${formatReportInterval(event.value).toLowerCase()}`,
  "interval-rejected": (event) => `Você recusou: ${formatReportInterval(event.value).toLowerCase()}`,
  cancelled: () => "A distribuidora retirou as propostas pendentes"
};

export function Updates({ meters, now, busy, onDecide, loadHistory }: UpdatesProps) {
  return (
    <>
      <PageHeader
        description="A distribuidora só altera o software ou a frequência de envio do seu medidor com a sua aprovação. A exceção são correções de segurança, que ficam em aviso público antes de serem aplicadas."
        title="Atualizações do medidor"
      />
      {meters.length === 0 && <Section><EmptyState title="Nenhum medidor associado a esta carteira" /></Section>}
      {meters.map((view) => (
        <MeterUpdates busy={busy} key={view.meter.id.toString()} loadHistory={loadHistory} now={now} onDecide={onDecide} view={view} />
      ))}
    </>
  );
}

function MeterUpdates({ view, now, busy, onDecide, loadHistory }: { view: CustomerMeterView; now: bigint; busy: boolean; onDecide: UpdatesProps["onDecide"]; loadHistory: UpdatesProps["loadHistory"] }) {
  const { meter, firmwareProposal, intervalProposal } = view;
  const [confirming, setConfirming] = useState<MeterDecision | null>(null);
  const [history, setHistory] = useState<UpdateEvent[] | null>(null);
  // Obrigatória: de segurança ou substituta de uma versão vigente suspensa (o contrato não aceita leituras dela).
  const security = firmwareProposal.enforceableAt !== 0n;
  const replacesSuspended = security && view.firmware !== null && !view.firmware.authorized;
  const enforceable = security && now >= firmwareProposal.enforceableAt;
  const name = `Medidor #${meter.id.toString()} · ${bytes32ToText(meter.deviceId) ?? formatBytes32(meter.deviceId)}`;

  useEffect(() => {
    let active = true;
    loadHistory(meter.id).then((events) => { if (active) setHistory(events); }).catch(() => { if (active) setHistory([]); });
    return () => { active = false; };
  }, [loadHistory, meter.id, firmwareProposal.version, intervalProposal.exists]);

  function decisionButtons(approve: MeterDecision, reject: MeterDecision | null, approveText: string, proposed: bigint | Address) {
    if (confirming !== null && (confirming === approve || confirming === reject)) {
      const chosen = confirming;
      const approving = chosen === approve;
      return (
        <div className="confirm-inline">
          <span>{approving ? "Confirmar a aprovação? A mudança vale assim que a operação for confirmada." : "Confirmar a recusa? Nada muda no seu medidor."}</span>
          <Button onClick={() => setConfirming(null)} size="sm" variant="ghost">Voltar</Button>
          <Button
            disabled={busy}
            onClick={() => {
              setConfirming(null);
              onDecide(chosen, meter.id, proposed);
            }}
            size="sm"
            variant={approving ? "primary" : "danger"}
          >
            {approving ? "Confirmar aprovação" : "Confirmar recusa"}
          </Button>
        </div>
      );
    }
    return (
      <div className="row-actions">
        <Button disabled={busy} onClick={() => setConfirming(approve)} variant="primary">{approveText}</Button>
        {reject && <Button disabled={busy} onClick={() => setConfirming(reject)}>Recusar</Button>}
      </div>
    );
  }

  return (
    <Section
      actions={<Badge tone={hasPendingDecision(view) ? "warning" : "success"}>{hasPendingDecision(view) ? "Aguardando sua decisão" : "Nenhuma pendência"}</Badge>}
      title={name}
    >
      <KeyValueList
        items={[
          { label: "Versão do software", value: meter.firmwareVersion ? formatFirmwareVersion(meter.firmwareVersion) : "Não definida" },
          { label: "Versão em uso no medidor", value: view.runningFirmwareVersion ? formatFirmwareVersion(view.runningFirmwareVersion) : "Ainda não informada" },
          { label: "Envio de leituras", value: formatReportInterval(view.reportIntervalSeconds) }
        ]}
      />
      {view.firmware?.description && <p className="update-notes"><strong>Sobre a versão atual:</strong> {view.firmware.description}</p>}

      {firmwareProposal.version !== 0n && (
        <div className={`update-card ${security ? "update-card-security" : ""}`}>
          <div className="update-card-head">
            {security ? <ShieldAlert aria-hidden size={18} /> : <ShieldCheck aria-hidden size={18} />}
            <strong>Nova versão {formatFirmwareVersion(firmwareProposal.version)}</strong>
            {security && <Badge tone="warning">{replacesSuspended ? "Substitui versão suspensa" : "Atualização de segurança"}</Badge>}
          </div>
          <p className="ui-muted">Proposta pela distribuidora em {formatDate(firmwareProposal.proposedAt)}.</p>
          {view.proposedFirmware?.description && <p className="update-notes">{view.proposedFirmware.description}</p>}
          {security ? (
            <Notice tone="warning">
              {enforceable
                ? `O aviso terminou: esta ${replacesSuspended ? "substituição" : "correção de segurança"} já pode ser aplicada. Você pode aplicá-la agora.`
                : `${replacesSuspended ? "A versão atual do seu medidor foi suspensa pela distribuidora, e ele não registra leituras até mudar de versão. Por isso esta substituição não pode ser recusada" : "Correções de segurança não podem ser recusadas"}. Ela poderá ser aplicada em ${formatDate(firmwareProposal.enforceableAt)} (faltam ${timeUntil(firmwareProposal.enforceableAt, now)}), ${SECURITY_UPDATE_NOTICE_DAYS} dias após o aviso. Você pode aprovar antes.`}
            </Notice>
          ) : (
            <p className="ui-muted">Se você recusar, o medidor continua na versão atual. A distribuidora pode enviar uma nova proposta depois.</p>
          )}
          {enforceable
            ? decisionButtons("enforceMeterFirmware", null, "Aplicar agora", firmwareProposal.version)
            : decisionButtons("approveMeterFirmware", security ? null : "rejectMeterFirmware", "Aprovar atualização", firmwareProposal.version)}
          <p className="footnote">Após a aprovação, o medidor baixa a nova versão em alguns minutos e só a instala se ela for idêntica à registrada pela distribuidora.</p>
        </div>
      )}

      {intervalProposal.exists && (
        <div className="update-card">
          <div className="update-card-head"><strong>Nova frequência de envio de leituras</strong></div>
          <KeyValueList
            items={[
              { label: "Atual", value: formatReportInterval(view.reportIntervalSeconds) },
              { label: "Proposta", value: formatReportInterval(intervalProposal.intervalSeconds) }
            ]}
          />
          <p className="ui-muted">
            Define de quanto em quanto tempo o medidor registra o consumo acumulado. Não muda o valor da sua fatura, que é calculada
            pelo consumo; envios mais frequentes deixam o acompanhamento mais detalhado.
          </p>
          {decisionButtons("approveMeterReportInterval", "rejectMeterReportInterval", "Aprovar frequência", intervalProposal.intervalSeconds)}
        </div>
      )}

      {hasCustomerChange(view) && (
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
            A distribuidora propôs transferir este medidor. Sem a sua anuência, a transferência só vale após o aviso
            {now < view.customerChange.effectiveAt ? ` (faltam ${timeUntil(view.customerChange.effectiveAt, now)})` : ""}. Se você não
            reconhece esta mudança, entre em contato com a distribuidora antes do prazo. Depois dela, a nova carteira passa a
            decidir sobre as atualizações deste medidor.
          </Notice>
          {decisionButtons("acceptMeterCustomerChange", null, "Aceitar transferência agora", view.customerChange.customer)}
        </div>
      )}

      {!hasPendingDecision(view) && <p className="ui-muted">Nenhuma mudança aguardando você neste medidor.</p>}

      <h3 className="subheading">Histórico de decisões</h3>
      {history === null && <p className="ui-muted">Carregando…</p>}
      {history?.length === 0 && <p className="ui-muted">Nenhuma proposta registrada para este medidor.</p>}
      {history && history.length > 0 && (
        <ol className="history-list">
          {history.slice(0, 20).map((event) => (
            <li key={`${event.hash}-${event.kind}`}>
              <time>{formatDate(event.timestamp)}</time>
              <span>{historyText[event.kind](event)}</span>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
