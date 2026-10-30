import { useState, type FormEvent } from "react";
import { Gauge, Plus } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  InfoTip,
  KeyValueList,
  Notice,
  PageHeader,
  Section,
  Skeleton,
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
import { PERMISSIONS, type Permission } from "../auth/permissions";
import type { MeterView, RegistrySnapshot } from "../blockchain/registry";
import { MeterWizard } from "../components/MeterWizard";
import { formatFirmwareVersion, parseFirmwareVersion } from "../meters/firmware";
import { customerFilter, firmwareVersionFilter } from "../meters/filters";
import { issueExplanations, issueLabels, meterStatus, statusInfo, statusSummary } from "../meters/meterStatus";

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
  // Correção da versão de firmware informada no cadastro (campo informativo).
  onSetFirmwareVersion: (meterId: bigint, version: bigint) => void;
  // Esconde o que o perfil não pode fazer (só organiza a tela: a API é quem autoriza). Sem a prop, tudo aparece.
  can?: (permission: Permission) => boolean;
}

const allowAll = () => true;

export function deviceLabel(view: MeterView): string {
  return bytes32ToText(view.meter.deviceId) ?? formatBytes32(view.meter.deviceId);
}

const statusFilterOptions = [
  { value: "operational", label: "Operacionais" },
  { value: "enrollment", label: "Aguardando ativação" },
  { value: "inactive", label: "Inativos" },
  { value: "tamper", label: "Com violação" }
];

const metersExport: CsvExport<MeterView> = {
  fileName: "lumen-medidores",
  columns: [
    { header: "Medidor", value: (view) => view.meter.id },
    { header: "ID do dispositivo", value: deviceLabel },
    { header: "Status", value: (view) => statusSummary(meterStatus(view)).label },
    { header: "Cliente", value: (view) => view.customer ?? "" },
    { header: "Versão do firmware", value: (view) => (view.meter.firmwareVersion ? formatFirmwareVersion(view.meter.firmwareVersion) : "") },
    { header: "Contador (kWh)", value: (view) => (view.readings.length ? csvDecimal(view.readings[view.readings.length - 1].energyWh, 3) : null) },
    { header: "Última leitura", value: (view) => (view.readings.length ? formatDate(view.readings[view.readings.length - 1].timestamp) : "") }
  ]
};

export function Meters({ meters, snapshot, actions, disabled, loading, onAssociate, onSetActive, onCustomerChange, onClearTamper, onSetFirmwareVersion, can = allowAll }: MetersProps) {
  const [wizardOpen, setWizardOpen] = useState(false);
  const [detailId, setDetailId] = useState<bigint | null>(null);
  const detail = meters.find((view) => view.meter.id === detailId) ?? null;

  const columns: Array<Column<MeterView>> = [
    { key: "id", header: "ID", render: (view) => <strong>#{view.meter.id.toString()}</strong>, sortValue: (view) => view.meter.id },
    { key: "device", header: "ID do dispositivo", render: (view) => <code>{deviceLabel(view)}</code>, sortValue: deviceLabel },
    {
      key: "status",
      header: "Status",
      info: statusInfo,
      render: (view) => {
        const status = meterStatus(view);
        const summary = statusSummary(status);
        return <Badge title={status.issues.map((issue) => issueLabels[issue]).join(" · ")} tone={summary.tone}>{summary.label}</Badge>;
      },
      sortValue: (view) => statusSummary(meterStatus(view)).label
    },
    { key: "customer", header: "Cliente", render: (view) => view.customer ? <code title={view.customer}>{formatAddress(view.customer)}</code> : <span className="ui-muted">Não associado</span>, sortValue: (view) => view.customer ?? "" },
    { key: "firmware", header: "Firmware", priority: "low", render: (view) => view.meter.firmwareVersion ? formatFirmwareVersion(view.meter.firmwareVersion) : <span className="ui-muted">—</span>, sortValue: (view) => view.meter.firmwareVersion },
    { key: "energy", header: "Contador", info: "Energia total medida desde a instalação, pela última leitura. Nunca diminui.", align: "end", priority: "low", render: (view) => view.readings.length ? formatKwh(view.readings[view.readings.length - 1].energyWh) : <span className="ui-muted">—</span>, sortValue: (view) => view.readings.at(-1)?.energyWh ?? null },
    { key: "last", header: "Última leitura", priority: "low", render: (view) => view.readings.length ? formatDate(view.readings[view.readings.length - 1].timestamp) : <span className="ui-muted">Sem leitura</span>, sortValue: (view) => view.readings.at(-1)?.timestamp ?? null },
    {
      key: "actions",
      header: "",
      render: (view) => <Button onClick={() => setDetailId(view.meter.id)} size="sm" variant="ghost">Detalhes</Button>
    }
  ];

  return (
    <>
      <PageHeader
        actions={can(PERMISSIONS.metersRegister)
          ? (
            <Button disabled={disabled || !snapshot} icon={<Plus aria-hidden size={16} />} onClick={() => setWizardOpen(true)} variant="primary">
              Cadastrar medidor
            </Button>
          )
          : undefined}
        description="Medidores cadastrados, com o dispositivo, a versão do firmware informada e o cliente associado."
        title="Medidores"
      />
      <Section flush>
        <DataTable
          caption="Medidores registrados"
          columns={columns}
          empty={
            loading
              ? <Skeleton label="Carregando medidores…" lines={4} />
              : <EmptyState icon={<Gauge size={20} />} title="Nenhum medidor registrado">Cadastre o primeiro medidor para começar a receber leituras.</EmptyState>
          }
          filters={[{
            label: "Status",
            options: statusFilterOptions,
            predicate: (view, value) => {
              const status = meterStatus(view);
              if (value === "operational") return status.operational;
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

      {snapshot && can(PERMISSIONS.metersRegister) && (
        <MeterWizard
          actions={actions}
          disabled={disabled}
          onClose={() => setWizardOpen(false)}
          open={wizardOpen}
          snapshot={snapshot}
        />
      )}

      {detail && (
        <MeterDetail
          can={can}
          disabled={disabled}
          onAssociate={onAssociate}
          onClose={() => setDetailId(null)}
          now={snapshot?.chainTimestamp ?? 0n}
          onClearTamper={onClearTamper}
          onCustomerChange={onCustomerChange}
          onSetActive={onSetActive}
          onSetFirmwareVersion={onSetFirmwareVersion}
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
  onAssociate,
  onSetActive,
  onSetFirmwareVersion,
  onCustomerChange,
  onClearTamper,
  can,
  now
}: {
  can: (permission: Permission) => boolean;
  view: MeterView;
  disabled: boolean;
  now: bigint;
  onCustomerChange: MetersProps["onCustomerChange"];
  onClearTamper: MetersProps["onClearTamper"];
  onClose: () => void;
  onSetFirmwareVersion: MetersProps["onSetFirmwareVersion"];
  onAssociate: (meterId: bigint, customer: string) => void;
  onSetActive: (meterId: bigint, active: boolean) => void;
}) {
  const [customer, setCustomer] = useState(view.customer ?? "");
  const [confirmToggle, setConfirmToggle] = useState(false);
  const [tamperReason, setTamperReason] = useState("");
  const [confirmTamper, setConfirmTamper] = useState(false);
  // Com cliente atual, a troca vira uma proposta em aviso público: pede confirmação antes da escrita.
  const [confirmCustomer, setConfirmCustomer] = useState(false);
  const [versionText, setVersionText] = useState(view.meter.firmwareVersion ? formatFirmwareVersion(view.meter.firmwareVersion).replace(/^v/, "") : "");
  const [versionError, setVersionError] = useState("");
  const status = meterStatus(view);
  const summary = statusSummary(status);
  const { meter, customerChange } = view;
  const changePending = !/^0x0+$/.test(customerChange.customer);
  // Primeiro cliente e troca de cliente são permissões distintas (como nas rotas da API).
  const canAssign = can(view.customer ? PERMISSIONS.customerChange : PERMISSIONS.customerAssign);
  const canSetVersion = can(PERMISSIONS.metersSetFirmwareVersion);
  const canSetActive = can(PERMISSIONS.metersSetActive);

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
          { label: "Identidade", value: bytes32ToText(meter.deviceIdentity) ?? formatBytes32(meter.deviceIdentity), mono: true, info: "Campo administrativo do cadastro, como número de série ou patrimônio. Não autentica o medidor." },
          { label: "Chave de assinatura", value: /^0x0+$/.test(meter.publicKey) ? "Não ativada" : formatBytes32(meter.publicKey), mono: true, info: "Chave pública que o medidor registra na ativação. Cada leitura vem assinada e só é aceita se a assinatura conferir com esta chave." },
          { label: "Versão do firmware", value: meter.firmwareVersion ? formatFirmwareVersion(meter.firmwareVersion) : "Não informada", info: "Informada no cadastro. É só informativa: não há verificação do programa que o medidor executa." },
          { label: "Registrado em", value: formatDate(meter.registeredAt) },
          { label: "Nº da última leitura", value: meter.lastSequence.toString(), info: "Cada leitura tem um número maior que a anterior; uma leitura repetida ou antiga é recusada." },
          { label: "Contador acumulado", value: formatKwh(meter.lastEnergyWh), info: "Energia total medida desde a instalação. Nunca diminui; a cobrança usa a diferença entre duas leituras." },
          { label: "Violação", value: meter.tamperDetected ? "Detectada · aguardando vistoria" : "Não detectada", info: "Aviso do medidor de abertura ou adulteração. Fica marcado até a regularização após a vistoria em campo." }
        ]}
      />

      {meter.tamperDetected && (
        <Notice title="Violação registrada pelo medidor" tone="danger">
          <p>
            As leituras continuam sendo aceitas, com a marcação de violação. Depois que a manutenção vistoriar o medidor no local,
            regularize aqui: o medidor volta a enviar leituras sem violação na próxima consulta ao serviço de leituras (até 5 minutos;
            reiniciá-lo antecipa). O histórico continua marcado e o motivo fica gravado no registro.
          </p>
          {!can(PERMISSIONS.tamperClear) && <p>A regularização é feita por gerente ou administrador.</p>}
          {can(PERMISSIONS.tamperClear) && <form
            className="inline-form"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              setConfirmTamper(true);
            }}
          >
            <Field
              id={`tamper-reason-${meter.id}`}
              info="Fica gravado no registro junto com a regularização e não pode ser apagado. Cite a ordem de serviço ou o lacre conferido."
              label="Motivo da regularização"
              required
            >
              <input onChange={(event) => { setTamperReason(event.target.value); setConfirmTamper(false); }} placeholder="Ex.: OS 123, lacre conferido" value={tamperReason} />
            </Field>
            {confirmTamper ? (
              <div className="confirm-inline" role="group" aria-label="Confirmar regularização">
                <span>Confirma que a vistoria em campo foi feita? A regularização fica gravada no registro e não pode ser desfeita.</span>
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
          </form>}
        </Notice>
      )}

      {changePending && (
        <Notice
          action={can(PERMISSIONS.customerChange)
            ? (
              <div className="row-actions">
                <Button disabled={disabled || now < customerChange.effectiveAt} onClick={() => onCustomerChange(meter.id, "apply")} size="sm">Aplicar troca</Button>
                <Button disabled={disabled} onClick={() => onCustomerChange(meter.id, "cancel")} size="sm" variant="ghost">Cancelar troca</Button>
              </div>
            )
            : undefined}
          title="Troca de cliente em aviso"
        >
          Nova carteira <code title={customerChange.customer}>{formatAddress(customerChange.customer)}</code>. Vale a partir de{" "}
          {formatDate(customerChange.effectiveAt)}, ou antes, se o cliente atual aceitar no portal dele.
        </Notice>
      )}

      {(canAssign || canSetVersion || canSetActive) && <div className="detail-actions">
        {canAssign && <form
          className="inline-form"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            if (view.customer) setConfirmCustomer(true);
            else onAssociate(meter.id, customer);
          }}
        >
          <Field
            hint={view.customer
              ? "Emita antes a cobrança do cliente atual: o consumo até a troca não poderá ser cobrado do novo."
              : "Depois de associado, trocar a carteira exige aviso público de 7 dias."}
            id={`customer-${meter.id}`}
            info={view.customer
              ? "Endereço da carteira do cliente: começa com 0x e tem 42 caracteres. O cliente copia da própria carteira (ex.: MetaMask). A troca fica em aviso público por 7 dias, ou vale antes se o cliente atual aceitar no portal dele. Cobranças já emitidas não mudam."
              : "Endereço da carteira do cliente: começa com 0x e tem 42 caracteres. O cliente copia da própria carteira (ex.: MetaMask). As cobranças do medidor vão para este endereço."}
            label={view.customer ? "Nova carteira do cliente" : "Carteira do cliente"}
          >
            <input autoComplete="off" onChange={(event) => { setCustomer(event.target.value); setConfirmCustomer(false); }} placeholder="0x…" value={customer} />
          </Field>
          {confirmCustomer ? (
            <div className="confirm-inline" role="group" aria-label="Confirmar troca de cliente">
              <span>Propor a troca? Ela fica em aviso público por 7 dias (ou vale antes, se o cliente atual aceitar).</span>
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
        </form>}
        {canSetVersion && <form
          className="inline-form"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const version = parseFirmwareVersion(versionText);
            if (version === null) {
              setVersionError("Use o formato 1.2.3 (depois do primeiro ponto, cada parte vai até 99).");
              return;
            }
            setVersionError("");
            onSetFirmwareVersion(meter.id, version);
          }}
        >
          <Field
            error={versionError}
            hint="Formato 1.2.3."
            id={`firmware-version-${meter.id}`}
            info="Só corrige o cadastro: não muda o programa do medidor nem a aceitação de leituras."
            label="Versão do firmware"
            required
          >
            <input autoComplete="off" onChange={(event) => { setVersionText(event.target.value); setVersionError(""); }} placeholder="1.5.0" value={versionText} />
          </Field>
          <Button disabled={disabled || !versionText.trim() || parseFirmwareVersion(versionText) === meter.firmwareVersion} type="submit">Corrigir versão</Button>
        </form>}
        {canSetActive && <div>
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
          <small className="ui-field-hint">Desativar só bloqueia o registro de novas leituras; não corta o fornecimento de energia.</small>
        </div>}
      </div>}

      <h3 className="subheading">Leituras ({view.readings.length})</h3>
      {view.readings.length === 0 ? (
        <p className="ui-muted">Este medidor ainda não tem leituras.</p>
      ) : (
        <div className="ui-table-scroll">
          <table className="ui-table ui-table-compact ui-table-responsive">
            <thead>
              <tr><th>Nº</th><th>Horário</th><th className="ui-align-end">Contador</th><th className="ui-align-end">Potência</th><th className="ui-align-end">Tensão</th><th className="ui-align-end"><abbr title="Fator de potência">FP</abbr><InfoTip label="Fator de potência">De 0 a 1: quanto da energia entregue vira trabalho útil. Perto de 1 é o esperado; valores baixos indicam carga indutiva, como motores.</InfoTip></th><th>Violação</th></tr>
            </thead>
            <tbody>
              {view.readings.slice().reverse().slice(0, 20).map((reading) => (
                <tr key={reading.sequence.toString()}>
                  <td data-label="Nº">{reading.sequence.toString()}</td>
                  <td className="ui-nowrap" data-label="Horário">{formatDate(reading.timestamp)}</td>
                  <td className="ui-align-end" data-label="Contador">{formatKwh(reading.energyWh)}</td>
                  <td className="ui-align-end" data-label="Potência">{formatMilli(reading.activePowerMw, "W")}</td>
                  <td className="ui-align-end" data-label="Tensão">{formatMilli(reading.voltageMv, "V")}</td>
                  <td className="ui-align-end" data-label="Fator de potência">{(reading.powerFactor / 1000).toFixed(3).replace(".", ",")}</td>
                  <td data-label="Violação">{reading.tamperDetected ? <Badge tone="danger">Sim</Badge> : "—"}</td>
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
