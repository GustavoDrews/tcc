import { useState, type FormEvent } from "react";
import { Gauge, Plus, Wrench } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  KeyValueList,
  Notice,
  PageHeader,
  Section,
  bytes32ToText,
  formatAddress,
  formatBytes32,
  formatDate,
  formatKwh,
  formatMilli,
  csvDecimal,
  type Column,
  type CsvExport
} from "@tcc/ui";
import type { AdminActions } from "../App";
import type { MeterView, RegistrySnapshot } from "../blockchain/registry";
import { MeterWizard } from "../components/MeterWizard";
import { formatFirmwareVersion } from "../meters/firmware";
import { customerFilter, firmwareVersionFilter } from "../meters/filters";
import { issueExplanations, issueLabels, meterStatus, needsConfiguration, statusSummary } from "../meters/meterStatus";

interface MetersProps {
  meters: MeterView[];
  snapshot: RegistrySnapshot | null;
  actions: AdminActions;
  disabled: boolean;
  loading: boolean;
  onAssociate: (meterId: bigint, customer: string) => void;
  onSetActive: (meterId: bigint, active: boolean) => void;
  onCustomerChange: (meterId: bigint, action: "apply" | "cancel") => void;
  onClearTamper: (meterId: bigint, reason: string) => void;
  // Medidor com cliente só muda de firmware por proposta, feita na página Firmware.
  onOpenFirmware: () => void;
}

export function deviceLabel(view: MeterView): string {
  return bytes32ToText(view.meter.deviceId) ?? formatBytes32(view.meter.deviceId);
}

const statusFilterOptions = [
  { value: "operational", label: "Operacionais" },
  { value: "configuration", label: "Pendentes de configuração" },
  { value: "enrollment", label: "Aguardando ativação" },
  { value: "inactive", label: "Inativos" },
  { value: "tamper", label: "Com tamper" }
];

const metersExport: CsvExport<MeterView> = {
  fileName: "lumen-medidores",
  columns: [
    { header: "Medidor", value: (view) => view.meter.id },
    { header: "ID do dispositivo", value: deviceLabel },
    { header: "Status", value: (view) => statusSummary(meterStatus(view)).label },
    { header: "Cliente", value: (view) => view.customer ?? "" },
    { header: "Firmware", value: (view) => (view.firmware ? formatFirmwareVersion(view.firmware.version) : "") },
    { header: "Contador (kWh)", value: (view) => (view.readings.length ? csvDecimal(view.readings[view.readings.length - 1].energyWh, 3) : null) },
    { header: "Última leitura", value: (view) => (view.readings.length ? formatDate(view.readings[view.readings.length - 1].timestamp) : "") }
  ]
};

export function Meters({ meters, snapshot, actions, disabled, loading, onAssociate, onSetActive, onCustomerChange, onClearTamper, onOpenFirmware }: MetersProps) {
  const [wizard, setWizard] = useState<{ open: boolean; resume: MeterView | null }>({ open: false, resume: null });
  const [detailId, setDetailId] = useState<bigint | null>(null);
  const detail = meters.find((view) => view.meter.id === detailId) ?? null;

  const columns: Array<Column<MeterView>> = [
    { key: "id", header: "ID", render: (view) => <strong>#{view.meter.id.toString()}</strong>, sortValue: (view) => view.meter.id },
    { key: "device", header: "ID do dispositivo", render: (view) => <code>{deviceLabel(view)}</code>, sortValue: deviceLabel },
    {
      key: "status",
      header: "Status",
      render: (view) => {
        const status = meterStatus(view);
        const summary = statusSummary(status);
        return <Badge title={status.issues.map((issue) => issueLabels[issue]).join(" · ")} tone={summary.tone}>{summary.label}</Badge>;
      },
      sortValue: (view) => statusSummary(meterStatus(view)).label
    },
    { key: "customer", header: "Cliente", render: (view) => view.customer ? <code title={view.customer}>{formatAddress(view.customer)}</code> : <span className="ui-muted">Não associado</span>, sortValue: (view) => view.customer ?? "" },
    { key: "firmware", header: "Firmware", priority: "low", render: (view) => view.firmware ? formatFirmwareVersion(view.firmware.version) : <span className="ui-muted">—</span>, sortValue: (view) => view.meter.firmwareVersion },
    { key: "energy", header: "Contador", align: "end", priority: "low", render: (view) => view.readings.length ? formatKwh(view.readings[view.readings.length - 1].energyWh) : <span className="ui-muted">—</span>, sortValue: (view) => view.readings.at(-1)?.energyWh ?? null },
    { key: "last", header: "Última leitura", priority: "low", render: (view) => view.readings.length ? formatDate(view.readings[view.readings.length - 1].timestamp) : <span className="ui-muted">Sem leitura</span>, sortValue: (view) => view.readings.at(-1)?.timestamp ?? null },
    {
      key: "actions",
      header: "",
      render: (view) => needsConfiguration(meterStatus(view)) && view.customer ? (
        <Button disabled={!snapshot} icon={<Wrench aria-hidden size={14} />} onClick={onOpenFirmware} size="sm">
          Propor firmware
        </Button>
      ) : needsConfiguration(meterStatus(view)) ? (
        <Button disabled={disabled || !snapshot} icon={<Wrench aria-hidden size={14} />} onClick={() => setWizard({ open: true, resume: view })} size="sm">
          Concluir configuração
        </Button>
      ) : (
        <Button onClick={() => setDetailId(view.meter.id)} size="sm" variant="ghost">Detalhes</Button>
      )
    }
  ];

  return (
    <>
      <PageHeader
        actions={
          <Button disabled={disabled || !snapshot} icon={<Plus aria-hidden size={16} />} onClick={() => setWizard({ open: true, resume: null })} variant="primary">
            Cadastrar medidor
          </Button>
        }
        description="Medidores cadastrados, com identidade, firmware e cliente associado."
        title="Medidores"
      />
      <Section flush>
        <DataTable
          caption="Medidores registrados"
          columns={columns}
          empty={
            <EmptyState icon={<Gauge size={20} />} title={loading ? "Carregando medidores…" : "Nenhum medidor registrado"}>
              {loading ? null : "Cadastre o primeiro medidor para começar a receber leituras."}
            </EmptyState>
          }
          filters={[{
            label: "Status",
            options: statusFilterOptions,
            predicate: (view, value) => {
              const status = meterStatus(view);
              if (value === "operational") return status.operational;
              if (value === "configuration") return needsConfiguration(status);
              if (value === "enrollment") return status.issues.includes("awaiting-enrollment");
              if (value === "inactive") return status.issues.includes("inactive");
              return status.tamper;
            }
          }, customerFilter, firmwareVersionFilter(meters)]}
          exportCsv={metersExport}
          initialSort={{ key: "id", direction: "asc" }}
          onRowClick={(view) => setDetailId(view.meter.id)}
          rowKey={(view) => view.meter.id.toString()}
          rows={meters}
          search={{ placeholder: "Buscar por medidor, dispositivo ou cliente", text: (view) => `#${view.meter.id} ${deviceLabel(view)} ${view.customer ?? ""}` }}
        />
      </Section>

      {snapshot && (
        <MeterWizard
          actions={actions}
          disabled={disabled}
          onClose={() => setWizard({ open: false, resume: null })}
          open={wizard.open}
          resume={wizard.resume}
          snapshot={snapshot}
        />
      )}

      {detail && (
        <MeterDetail
          disabled={disabled}
          onAssociate={onAssociate}
          onClose={() => setDetailId(null)}
          onConfigure={() => {
            setDetailId(null);
            if (detail.customer) onOpenFirmware();
            else setWizard({ open: true, resume: detail });
          }}
          now={snapshot?.chainTimestamp ?? 0n}
          onClearTamper={onClearTamper}
          onCustomerChange={onCustomerChange}
          onSetActive={onSetActive}
          view={detail}
        />
      )}
    </>
  );
}

function MeterDetail({
  view,
  disabled,
  onClose,
  onConfigure,
  onAssociate,
  onSetActive,
  onCustomerChange,
  onClearTamper,
  now
}: {
  view: MeterView;
  disabled: boolean;
  now: bigint;
  onCustomerChange: MetersProps["onCustomerChange"];
  onClearTamper: MetersProps["onClearTamper"];
  onClose: () => void;
  onConfigure: () => void;
  onAssociate: (meterId: bigint, customer: string) => void;
  onSetActive: (meterId: bigint, active: boolean) => void;
}) {
  const [customer, setCustomer] = useState(view.customer ?? "");
  const [confirmToggle, setConfirmToggle] = useState(false);
  const [tamperReason, setTamperReason] = useState("");
  const [confirmTamper, setConfirmTamper] = useState(false);
  // Trocar o cliente cancela propostas pendentes no contrato: com cliente atual, pede confirmação antes da escrita.
  const [confirmCustomer, setConfirmCustomer] = useState(false);
  const status = meterStatus(view);
  const summary = statusSummary(status);
  const { meter, customerChange } = view;
  const changePending = !/^0x0+$/.test(customerChange.customer);

  return (
    <Dialog
      description={<Badge tone={summary.tone}>{summary.label}</Badge>}
      onClose={onClose}
      open
      size="lg"
      title={`Medidor #${meter.id} · ${deviceLabel(view)}`}
    >
      {status.issues.length > 0 && (
        <Notice
          action={needsConfiguration(status) ? <Button disabled={disabled} onClick={onConfigure} size="sm">{view.customer ? "Propor firmware" : "Concluir configuração"}</Button> : undefined}
          title="Este medidor não aceita leituras no momento"
          tone="warning"
        >
          <ul className="issue-list">
            {status.issues.map((issue) => <li key={issue}><strong>{issueLabels[issue]}:</strong> {issueExplanations[issue]}</li>)}
          </ul>
        </Notice>
      )}

      <KeyValueList
        items={[
          { label: "ID do dispositivo", value: formatBytes32(meter.deviceId), mono: true },
          { label: "Identidade", value: bytes32ToText(meter.deviceIdentity) ?? formatBytes32(meter.deviceIdentity), mono: true },
          { label: "Chave de assinatura", value: /^0x0+$/.test(meter.publicKey) ? "Não ativada" : formatBytes32(meter.publicKey), mono: true },
          { label: "Versão vigente", value: view.firmware ? `${formatFirmwareVersion(view.firmware.version)} · ${view.firmware.authorized ? "liberada" : "suspensa"}` : "Não definida" },
          { label: "Versão em execução", value: view.runningFirmwareVersion ? formatFirmwareVersion(view.runningFirmwareVersion) : "Ainda não informada" },
          {
            label: "Código em execução",
            value: /^0x0+$/.test(view.runningFirmwareHash)
              ? "Não informado pelo medidor"
              : <><code title={view.runningFirmwareHash}>{formatBytes32(view.runningFirmwareHash)}</code> <Badge tone={view.runningFirmwareDivergent ? "danger" : "success"}>{view.runningFirmwareDivergent ? "diferente do publicado" : "confere com o publicado"}</Badge></>
          },
          { label: "Registrado em", value: formatDate(meter.registeredAt) },
          { label: "Nº da última leitura", value: meter.lastSequence.toString() },
          { label: "Contador acumulado", value: formatKwh(meter.lastEnergyWh) },
          { label: "Violação", value: meter.tamperDetected ? "Detectada (aguardando vistoria)" : "Não detectada" }
        ]}
      />

      {meter.tamperDetected && (
        <Notice title="Violação registrada pelo medidor" tone="danger">
          <p>
            As leituras continuam aceitas, com a marcação. Depois que a equipe de manutenção vistoriar o medidor no local, regularize
            aqui: leituras sem violação voltam a ser aceitas e o medidor limpa o próprio registro na próxima consulta de configuração
            (até 5 min; reiniciá-lo antecipa). O histórico continua marcado e o motivo fica gravado on-chain.
          </p>
          <form
            className="inline-form"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              setConfirmTamper(true);
            }}
          >
            <Field id={`tamper-reason-${meter.id}`} label="Motivo da regularização" required>
              <input onChange={(event) => { setTamperReason(event.target.value); setConfirmTamper(false); }} placeholder="Ex.: OS 123, lacre conferido" value={tamperReason} />
            </Field>
            {confirmTamper ? (
              <div className="confirm-inline" role="group" aria-label="Confirmar regularização">
                <span>Confirma que a vistoria em campo foi feita? A regularização é registrada on-chain e não pode ser desfeita.</span>
                <Button onClick={() => setConfirmTamper(false)} size="sm" variant="ghost">Cancelar</Button>
                <Button
                  disabled={disabled}
                  onClick={() => {
                    setConfirmTamper(false);
                    onClearTamper(meter.id, tamperReason.trim());
                  }}
                  size="sm"
                  variant="danger"
                >
                  Confirmar regularização
                </Button>
              </div>
            ) : (
              <Button disabled={disabled || !tamperReason.trim()} type="submit">Regularizar após vistoria</Button>
            )}
          </form>
        </Notice>
      )}

      {changePending && (
        <Notice
          action={
            <div className="row-actions">
              <Button disabled={disabled || now < customerChange.effectiveAt} onClick={() => onCustomerChange(meter.id, "apply")} size="sm">Aplicar troca</Button>
              <Button disabled={disabled} onClick={() => onCustomerChange(meter.id, "cancel")} size="sm" variant="ghost">Cancelar troca</Button>
            </div>
          }
          title="Troca de cliente em aviso"
        >
          Nova carteira <code title={customerChange.customer}>{formatAddress(customerChange.customer)}</code>. Vale a partir de{" "}
          {formatDate(customerChange.effectiveAt)}, ou antes, se o cliente atual aceitar no portal dele.
        </Notice>
      )}

      <div className="detail-actions">
        <form
          className="inline-form"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            if (view.customer) setConfirmCustomer(true);
            else onAssociate(meter.id, customer);
          }}
        >
          <Field
            hint={view.customer
              ? "Com cliente associado, a troca fica pública por 7 dias antes de valer (ou vale antes, se o cliente atual aceitar). Ao valer, cobranças já emitidas não mudam e propostas pendentes são canceladas. O consumo até a troca valer fica com o cliente atual e não poderá ser cobrado do novo: emita a cobrança antes."
              : "Associa o primeiro cliente; a partir daí, firmware e intervalo só mudam com a aprovação dele."}
            id={`customer-${meter.id}`}
            label="Carteira do cliente"
          >
            <input autoComplete="off" onChange={(event) => { setCustomer(event.target.value); setConfirmCustomer(false); }} placeholder="0x…" value={customer} />
          </Field>
          {confirmCustomer ? (
            <div className="confirm-inline" role="group" aria-label="Confirmar troca de cliente">
              <span>Propor a troca? Ela fica em aviso público por 7 dias; ao valer, propostas pendentes de firmware e de período são canceladas.</span>
              <Button onClick={() => setConfirmCustomer(false)} size="sm" variant="ghost">Cancelar</Button>
              <Button
                disabled={disabled}
                onClick={() => {
                  setConfirmCustomer(false);
                  onAssociate(meter.id, customer);
                }}
                size="sm"
                variant="danger"
              >
                Confirmar proposta
              </Button>
            </div>
          ) : (
            <Button disabled={disabled || !customer.trim()} type="submit">{view.customer ? "Propor troca" : "Associar"}</Button>
          )}
        </form>
        <div>
          {confirmToggle ? (
            <div className="confirm-inline">
              <span>{meter.active ? "Desativar? O medidor deixará de aceitar novas leituras." : "Ativar o medidor?"}</span>
              <Button onClick={() => setConfirmToggle(false)} size="sm" variant="ghost">Cancelar</Button>
              <Button
                disabled={disabled}
                onClick={() => {
                  setConfirmToggle(false);
                  onSetActive(meter.id, !meter.active);
                }}
                size="sm"
                variant={meter.active ? "danger" : "primary"}
              >
                Confirmar
              </Button>
            </div>
          ) : (
            <Button disabled={disabled} onClick={() => setConfirmToggle(true)} variant={meter.active ? "danger" : "secondary"}>
              {meter.active ? "Desativar medidor" : "Ativar medidor"}
            </Button>
          )}
        </div>
      </div>

      <h3 className="subheading">Leituras ({view.readings.length})</h3>
      {view.readings.length === 0 ? (
        <p className="ui-muted">Este medidor ainda não tem leituras.</p>
      ) : (
        <div className="ui-table-scroll">
          <table className="ui-table ui-table-compact">
            <thead>
              <tr><th>#</th><th>Horário</th><th className="ui-align-end">Contador</th><th className="ui-align-end">Potência</th><th className="ui-align-end">Tensão</th><th className="ui-align-end">FP</th><th>Violação</th></tr>
            </thead>
            <tbody>
              {view.readings.slice().reverse().slice(0, 20).map((reading) => (
                <tr key={reading.sequence.toString()}>
                  <td>{reading.sequence.toString()}</td>
                  <td className="ui-nowrap">{formatDate(reading.timestamp)}</td>
                  <td className="ui-align-end">{formatKwh(reading.energyWh)}</td>
                  <td className="ui-align-end">{formatMilli(reading.activePowerMw, "W")}</td>
                  <td className="ui-align-end">{formatMilli(reading.voltageMv, "V")}</td>
                  <td className="ui-align-end">{(reading.powerFactor / 1000).toFixed(3).replace(".", ",")}</td>
                  <td>{reading.tamperDetected ? <Badge tone="danger">Sim</Badge> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {view.readings.length > 20 && <p className="ui-muted">Exibindo as 20 leituras mais recentes.</p>}
        </div>
      )}
    </Dialog>
  );
}
