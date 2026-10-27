import { useEffect, useState, type FormEvent } from "react";
import { HardDriveDownload, Plus } from "lucide-react";
import type { Firmware as FirmwareRecord } from "@tcc/types/src/index";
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
  SECURITY_UPDATE_NOTICE_DAYS,
  Section,
  formatAddress,
  formatBytes32,
  formatDate,
  type Column,
  type CsvExport,
  type TableFilter,
  type TransactionState
} from "@tcc/ui";
import type { MeterEvent, MeterView, RegistrySnapshot, RegistryWrite } from "../blockchain/registry";
import {
  MAX_DESCRIPTION_BYTES,
  descriptionBytes,
  emptyFirmwareDraft,
  formatFirmwareVersion,
  formatReportInterval,
  parseFirmwareHash,
  parseFirmwareVersion,
  parseReportIntervalMinutes,
  sha256OfFile,
  updateState,
  updateStateLabels,
  updateStateTones,
  validateFirmwareDraft,
  type FirmwareDraft,
  type FirmwareDraftErrors,
  type UpdateState
} from "../meters/firmware";
import { deviceLabel } from "./Meters";

export type TxLabels = Partial<Record<Exclude<TransactionState["phase"], "idle" | "error" | "reverted">, string>>;

interface FirmwareProps {
  meters: MeterView[];
  snapshot: RegistrySnapshot | null;
  disabled: boolean;
  loading: boolean;
  onWrite: (action: RegistryWrite, labels: TxLabels) => void;
  loadHistory: (meterId: bigint) => Promise<MeterEvent[]>;
}

function labels(working: string, done: string): TxLabels {
  return { preparing: `${working}…`, "awaiting-wallet": "Confirme a operação na sua carteira…", submitted: `${working}…`, confirming: `${working}…`, confirmed: done };
}

function stateDetail(state: UpdateState): string | null {
  if (state.kind === "awaiting-customer") return `${formatFirmwareVersion(state.version)} proposta ao cliente`;
  if (state.kind === "security-notice") return `${formatFirmwareVersion(state.version)} aplicável a partir de ${formatDate(state.enforceableAt)}`;
  if (state.kind === "security-ready") return `${formatFirmwareVersion(state.version)} pode ser aplicada agora`;
  return null;
}

export function Firmware({ meters, snapshot, disabled, loading, onWrite, loadHistory }: FirmwareProps) {
  const [registering, setRegistering] = useState(false);
  const [managing, setManaging] = useState<bigint | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<bigint | null>(null);
  const catalog = snapshot?.firmwareCatalog.all ?? [];
  const authorized = snapshot?.firmwareCatalog.authorized ?? [];
  const now = snapshot?.chainTimestamp ?? 0n;
  const managed = meters.find((view) => view.meter.id === managing) ?? null;
  const pendingDecisions = meters.filter((view) => view.firmwareProposal.version !== 0n || view.intervalProposal.exists).length;

  // Filtros e exportação usam o snapshot já carregado (sem consultas extras ao contrato).
  const catalogFilters: Array<TableFilter<FirmwareRecord>> = [{
    label: "Disponibilidade",
    options: [{ value: "authorized", label: "Liberada" }, { value: "not-authorized", label: "Não liberada" }],
    predicate: (firmware, value) => firmware.authorized === (value === "authorized")
  }];
  const meterFilters: Array<TableFilter<MeterView>> = [
    {
      label: "Situação",
      options: (Object.keys(updateStateLabels) as Array<UpdateState["kind"]>).map((kind) => ({ value: kind, label: updateStateLabels[kind] })),
      predicate: (view, value) => updateState(view, now).kind === value
    },
    {
      label: "Proposta",
      options: [
        { value: "firmware", label: "Firmware pendente" },
        { value: "interval", label: "Intervalo pendente" },
        { value: "none", label: "Sem proposta" }
      ],
      predicate: (view, value) => {
        const firmware = view.firmwareProposal.version !== 0n;
        if (value === "firmware") return firmware;
        if (value === "interval") return view.intervalProposal.exists;
        return !firmware && !view.intervalProposal.exists;
      }
    }
  ];
  const meterExport: CsvExport<MeterView> = {
    fileName: "lumen-firmware-medidores",
    columns: [
      { header: "Medidor", value: (view) => view.meter.id },
      { header: "Dispositivo", value: deviceLabel },
      { header: "Cliente", value: (view) => view.customer ?? "Em instalação" },
      { header: "Versão vigente", value: (view) => (view.meter.firmwareVersion ? formatFirmwareVersion(view.meter.firmwareVersion) : "") },
      { header: "Em execução", value: (view) => (view.runningFirmwareVersion ? formatFirmwareVersion(view.runningFirmwareVersion) : "") },
      { header: "Situação", value: (view) => updateStateLabels[updateState(view, now).kind] },
      { header: "Detalhe", value: (view) => stateDetail(updateState(view, now)) ?? "" },
      { header: "Envio de leituras", value: (view) => formatReportInterval(view.reportIntervalSeconds) }
    ]
  };

  const catalogColumns: Array<Column<FirmwareRecord>> = [
    { key: "version", header: "Versão", render: (firmware) => <strong>{formatFirmwareVersion(firmware.version)}</strong>, sortValue: (firmware) => firmware.version },
    { key: "notes", header: "Notas da versão", render: (firmware) => <span className="notes-cell">{firmware.description}</span> },
    {
      key: "security",
      header: "Nível de segurança",
      align: "end",
      render: (firmware) => <span title="Medidores nunca voltam para versões de nível menor. Uma versão de nível maior é tratada como atualização de segurança.">{firmware.securityVersion.toString()}</span>,
      sortValue: (firmware) => firmware.securityVersion
    },
    { key: "hash", header: "Impressão digital", priority: "low", render: (firmware) => <code title={firmware.firmwareHash}>{formatBytes32(firmware.firmwareHash)}</code> },
    { key: "registered", header: "Registrada em", priority: "low", render: (firmware) => formatDate(firmware.registeredAt), sortValue: (firmware) => firmware.registeredAt },
    { key: "meters", header: "Medidores", align: "end", render: (firmware) => meters.filter((view) => view.meter.firmwareVersion === firmware.version).length.toString() },
    { key: "state", header: "Disponibilidade", render: (firmware) => <Badge tone={firmware.authorized ? "success" : "neutral"}>{firmware.authorized ? "Liberada" : "Não liberada"}</Badge> },
    {
      key: "actions",
      header: "",
      render: (firmware) => {
        const version = formatFirmwareVersion(firmware.version);
        if (!firmware.authorized) {
          return (
            <Button disabled={disabled} onClick={() => onWrite({ functionName: "authorizeFirmware", args: [firmware.version] }, labels(`Liberando a versão ${version}`, `Versão ${version} liberada para os medidores.`))} size="sm">
              Liberar
            </Button>
          );
        }
        if (confirmRevoke === firmware.version) {
          return (
            <div className="confirm-inline">
              <span>Medidores nesta versão deixam de ter leituras aceitas.</span>
              <Button onClick={() => setConfirmRevoke(null)} size="sm" variant="ghost">Cancelar</Button>
              <Button
                disabled={disabled}
                onClick={() => {
                  setConfirmRevoke(null);
                  onWrite({ functionName: "revokeFirmware", args: [firmware.version] }, labels(`Suspendendo a versão ${version}`, `Versão ${version} suspensa.`));
                }}
                size="sm"
                variant="danger"
              >
                Suspender
              </Button>
            </div>
          );
        }
        return <Button disabled={disabled} onClick={() => setConfirmRevoke(firmware.version)} size="sm" variant="ghost">Suspender</Button>;
      }
    }
  ];

  const meterColumns: Array<Column<MeterView>> = [
    { key: "id", header: "Medidor", render: (view) => <strong>#{view.meter.id.toString()}</strong>, sortValue: (view) => view.meter.id },
    { key: "device", header: "Dispositivo", render: (view) => <code>{deviceLabel(view)}</code>, sortValue: deviceLabel },
    { key: "customer", header: "Cliente", priority: "low", render: (view) => view.customer ? <code title={view.customer}>{formatAddress(view.customer)}</code> : <span className="ui-muted">Em instalação</span> },
    { key: "active", header: "Versão vigente", render: (view) => view.meter.firmwareVersion ? formatFirmwareVersion(view.meter.firmwareVersion) : <span className="ui-muted">—</span>, sortValue: (view) => view.meter.firmwareVersion },
    {
      key: "running",
      header: "Em execução",
      render: (view) => view.runningFirmwareVersion
        ? <>{formatFirmwareVersion(view.runningFirmwareVersion)}{view.runningFirmwareDivergent && <> <Badge title={`Código informado: ${view.runningFirmwareHash}`} tone="danger">código diverge</Badge></>}</>
        : <span className="ui-muted">—</span>,
      sortValue: (view) => view.runningFirmwareVersion
    },
    {
      key: "state",
      header: "Situação",
      render: (view) => {
        const state = updateState(view, now);
        const detail = stateDetail(state);
        return (
          <div className="state-cell">
            <Badge tone={updateStateTones[state.kind]}>{updateStateLabels[state.kind]}</Badge>
            {detail && <small className="ui-muted">{detail}</small>}
            {view.intervalProposal.exists && <small className="ui-muted">Intervalo proposto: {formatReportInterval(view.intervalProposal.intervalSeconds).toLowerCase()}</small>}
          </div>
        );
      },
      sortValue: (view) => updateStateLabels[updateState(view, now).kind]
    },
    { key: "interval", header: "Envio de leituras", priority: "low", render: (view) => formatReportInterval(view.reportIntervalSeconds), sortValue: (view) => view.reportIntervalSeconds },
    { key: "actions", header: "", render: (view) => <Button disabled={!snapshot} onClick={() => setManaging(view.meter.id)} size="sm">Gerenciar</Button> }
  ];

  return (
    <>
      <PageHeader
        actions={
          <Button disabled={disabled || !snapshot} icon={<Plus aria-hidden size={16} />} onClick={() => setRegistering(true)} variant="primary">
            Nova versão
          </Button>
        }
        description="Versões, atualização remota e intervalo de envio. Em medidores com cliente, mudanças dependem da aprovação dele."
        title="Firmware dos medidores"
      />

      <details className="how-it-works">
        <summary>Como funciona a atualização remota</summary>
        <ol>
          <li><strong>Publique o pacote</strong> da nova versão no servidor de distribuição de firmware.</li>
          <li><strong>Registre a versão</strong> aqui com a impressão digital do pacote e as notas da versão. Esses dados ficam públicos e permanentes no registro.</li>
          <li><strong>Libere a versão</strong> e proponha-a aos medidores. Medidores ainda sem cliente recebem a versão diretamente.</li>
          <li><strong>O cliente decide</strong> no portal dele. Atualizações de segurança (nível maior) não podem ser recusadas e ficam em aviso por {SECURITY_UPDATE_NOTICE_DAYS} dias antes de poderem ser aplicadas.</li>
          <li><strong>O medidor instala</strong> na próxima verificação (em até 5 minutos), somente se o pacote baixado tiver exatamente a impressão digital registrada. Se a nova versão falhar, ele volta sozinho para a anterior.</li>
        </ol>
      </details>

      {pendingDecisions > 0 && (
        <Notice tone="info" title={`${pendingDecisions} medidor(es) com proposta aguardando decisão`}>
          O valor vigente só muda depois da aprovação do cliente ou, em atualizações de segurança, ao fim do aviso.
        </Notice>
      )}

      <Section description="Versões registradas. Só versões liberadas podem ser propostas ou atribuídas." flush title="Catálogo de versões">
        <DataTable
          caption="Versões de firmware"
          columns={catalogColumns}
          empty={<EmptyState icon={<HardDriveDownload size={20} />} title={loading ? "Carregando versões…" : "Nenhuma versão registrada"} />}
          filters={catalogFilters}
          initialSort={{ key: "version", direction: "desc" }}
          rowKey={(firmware) => firmware.version.toString()}
          rows={catalog}
        />
      </Section>

      <Section description="Versão vigente é a autorizada no registro; versão em execução é a informada pelo próprio medidor." flush title="Medidores">
        <DataTable
          caption="Firmware por medidor"
          columns={meterColumns}
          empty={<EmptyState title={loading ? "Carregando medidores…" : "Nenhum medidor registrado"} />}
          exportCsv={meterExport}
          filters={meterFilters}
          initialSort={{ key: "id", direction: "asc" }}
          rowKey={(view) => view.meter.id.toString()}
          rows={meters}
          search={{ placeholder: "Buscar por medidor, dispositivo ou cliente", text: (view) => `#${view.meter.id} ${deviceLabel(view)} ${view.customer ?? ""}` }}
        />
      </Section>

      {registering && (
        <RegisterFirmwareDialog
          catalog={catalog}
          disabled={disabled}
          onClose={() => setRegistering(false)}
          onSubmit={(action, version) => {
            setRegistering(false);
            onWrite(action, labels(`Registrando a versão ${version}`, `Versão ${version} registrada. Libere-a no catálogo para poder propô-la aos medidores.`));
          }}
        />
      )}

      {managed && (
        <MeterFirmwareDialog
          authorized={authorized}
          catalog={catalog}
          disabled={disabled}
          loadHistory={loadHistory}
          now={now}
          onClose={() => setManaging(null)}
          onSubmit={(action, txLabels) => {
            setManaging(null);
            onWrite(action, txLabels);
          }}
          view={managed}
        />
      )}
    </>
  );
}

function RegisterFirmwareDialog({
  catalog,
  disabled,
  onClose,
  onSubmit
}: {
  catalog: readonly FirmwareRecord[];
  disabled: boolean;
  onClose: () => void;
  onSubmit: (action: RegistryWrite, version: string) => void;
}) {
  const [draft, setDraft] = useState<FirmwareDraft>(emptyFirmwareDraft);
  const [errors, setErrors] = useState<FirmwareDraftErrors>({});
  const [hashing, setHashing] = useState(false);
  const [fileName, setFileName] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const version = parseFirmwareVersion(draft.version);
  const hash = parseFirmwareHash(draft.hash);
  const highestLevel = catalog.reduce((max, firmware) => (firmware.securityVersion > max ? firmware.securityVersion : max), 0n);

  async function selectFile(file: File | undefined) {
    if (!file) return;
    setHashing(true);
    try {
      const digest = await sha256OfFile(file);
      setFileName(file.name);
      setDraft((current) => ({ ...current, hash: digest }));
      setErrors((current) => ({ ...current, hash: undefined }));
    } finally {
      setHashing(false);
    }
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found = validateFirmwareDraft(draft, catalog);
    setErrors(found);
    if (Object.keys(found).length === 0) setReviewing(true);
  }

  if (reviewing && version !== null && hash !== null) {
    const level = BigInt(draft.securityVersion.trim());
    return (
      <Dialog description="Confira antes de assinar. Estes dados ficam públicos e não podem ser alterados depois." onClose={onClose} open title="Registrar nova versão">
        <KeyValueList
          items={[
            { label: "Versão", value: formatFirmwareVersion(version) },
            { label: "Nível de segurança", value: `${level}${level > highestLevel && highestLevel > 0n ? " (atualização de segurança)" : ""}` },
            { label: "Impressão digital (SHA-256)", value: hash, mono: true },
            { label: "Pacote", value: fileName || "Informado manualmente" }
          ]}
        />
        <h3 className="subheading">Notas da versão</h3>
        <p className="notes-preview">{draft.description.trim()}</p>
        <Notice tone="info">Depois de registrada, a versão precisa ser liberada no catálogo antes de ser proposta aos medidores.</Notice>
        <div className="form-actions">
          <Button onClick={() => setReviewing(false)} variant="ghost">Voltar e editar</Button>
          <Button
            disabled={disabled}
            onClick={() => onSubmit({ functionName: "registerFirmware", args: [version, hash, level, draft.description.trim()] }, formatFirmwareVersion(version))}
            variant="primary"
          >
            Registrar versão
          </Button>
        </div>
      </Dialog>
    );
  }

  const usedBytes = descriptionBytes(draft.description);
  return (
    <Dialog description="Cadastre uma versão já publicada no servidor de distribuição de firmware." onClose={onClose} open title="Registrar nova versão">
      <form className="form-stack" noValidate onSubmit={review}>
        <Field error={errors.version} hint="Número da versão compilada, por exemplo 1.2.0." id="firmware-version" label="Versão" required>
          <input autoComplete="off" onChange={(event) => setDraft({ ...draft, version: event.target.value })} placeholder="1.2.0" value={draft.version} />
        </Field>
        <Field hint="O arquivo é lido apenas neste navegador para calcular a impressão digital. Ele não é enviado." id="firmware-file" label="Pacote de firmware (.bin)">
          <input accept=".bin,application/octet-stream" onChange={(event) => void selectFile(event.target.files?.[0])} type="file" />
        </Field>
        <Field
          error={errors.hash}
          hint={hashing ? "Calculando a impressão digital…" : "Preenchida automaticamente pelo pacote, ou cole a informada pelo servidor de distribuição. O medidor só instala um pacote idêntico."}
          id="firmware-hash"
          label="Impressão digital (SHA-256)"
          required
        >
          <input autoComplete="off" onChange={(event) => setDraft({ ...draft, hash: event.target.value })} placeholder="0x…" value={draft.hash} />
        </Field>
        <Field
          error={errors.securityVersion}
          hint={`Mantenha o mesmo nível em versões comuns. Aumente apenas em correções de segurança: os medidores não voltam para níveis menores, e a atualização pode ser aplicada após ${SECURITY_UPDATE_NOTICE_DAYS} dias de aviso mesmo sem aprovação do cliente.${highestLevel > 0n ? ` Maior nível no catálogo: ${highestLevel}.` : ""}`}
          id="firmware-security"
          label="Nível de segurança"
          required
        >
          <input inputMode="numeric" onChange={(event) => setDraft({ ...draft, securityVersion: event.target.value })} value={draft.securityVersion} />
        </Field>
        <Field
          error={errors.description}
          hint={`O que muda para o cliente, em linguagem simples. ${usedBytes}/${MAX_DESCRIPTION_BYTES}`}
          id="firmware-description"
          label="Notas da versão"
          required
        >
          <textarea onChange={(event) => setDraft({ ...draft, description: event.target.value })} placeholder="Ex.: leituras mais estáveis quando o Wi-Fi oscila." rows={3} value={draft.description} />
        </Field>
        <div className="form-actions">
          <Button onClick={onClose} type="button" variant="ghost">Cancelar</Button>
          <Button disabled={hashing} type="submit" variant="primary">Revisar</Button>
        </div>
      </form>
    </Dialog>
  );
}

const historyLabels: Record<MeterEvent["kind"], (event: MeterEvent) => string> = {
  "firmware-proposed": (event) => `Versão ${formatFirmwareVersion(event.value)} proposta${event.enforceableAt ? ` (segurança, aplicável a partir de ${formatDate(event.enforceableAt)})` : ""}`,
  "firmware-approved": (event) => `Cliente aprovou a versão ${formatFirmwareVersion(event.value)}`,
  "firmware-rejected": (event) => `Cliente recusou a versão ${formatFirmwareVersion(event.value)}`,
  "firmware-enforced": (event) => `Atualização de segurança ${formatFirmwareVersion(event.value)} aplicada após o aviso`,
  "firmware-applied": (event) => `Versão vigente passou a ser ${formatFirmwareVersion(event.value)}`,
  "interval-proposed": (event) => `Intervalo proposto: ${formatReportInterval(event.value).toLowerCase()}`,
  "interval-approved": (event) => `Cliente aprovou o intervalo: ${formatReportInterval(event.value).toLowerCase()}`,
  "interval-rejected": (event) => `Cliente recusou o intervalo: ${formatReportInterval(event.value).toLowerCase()}`,
  "interval-applied": (event) => `Intervalo vigente: ${formatReportInterval(event.value).toLowerCase()}`,
  "proposals-cancelled": () => "Propostas pendentes canceladas pela distribuidora",
  "running-reported": (event) => `Medidor informou estar executando ${formatFirmwareVersion(event.value)}${event.codeMatches === undefined ? " (código não informado)" : event.codeMatches ? " (código confere com o publicado)" : " (código diferente do publicado: leituras recusadas)"}`
};

function MeterFirmwareDialog({
  view,
  authorized,
  catalog,
  disabled,
  now,
  loadHistory,
  onClose,
  onSubmit
}: {
  view: MeterView;
  authorized: readonly FirmwareRecord[];
  catalog: readonly FirmwareRecord[];
  disabled: boolean;
  now: bigint;
  loadHistory: (meterId: bigint) => Promise<MeterEvent[]>;
  onClose: () => void;
  onSubmit: (action: RegistryWrite, labels: TxLabels) => void;
}) {
  const { meter } = view;
  const hasCustomer = view.customer !== null;
  const [version, setVersion] = useState("");
  const [minutes, setMinutes] = useState("");
  const [intervalError, setIntervalError] = useState("");
  const [history, setHistory] = useState<MeterEvent[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const state = updateState(view, now);
  const activeLevel = view.firmware?.securityVersion ?? 0n;
  const options = [...authorized].filter((firmware) => firmware.version !== meter.firmwareVersion).sort((a, b) => (a.version < b.version ? 1 : -1));
  const selected = options.find((firmware) => firmware.version.toString() === version);
  const securityUpdate = Boolean(selected && meter.firmwareVersion !== 0n && selected.securityVersion > activeLevel);
  // A versão vigente foi suspensa: o contrato torna a substituta obrigatória (com aviso), senão o medidor ficaria sem leituras.
  const replacesRevoked = Boolean(selected && view.firmware && !view.firmware.authorized);
  const mandatory = securityUpdate || replacesRevoked;
  const proposed = catalog.find((firmware) => firmware.version === view.firmwareProposal.version);
  const meterName = `#${meter.id} · ${deviceLabel(view)}`;

  useEffect(() => {
    let active = true;
    loadHistory(meter.id)
      .then((events) => { if (active) setHistory(events); })
      .catch(() => { if (active) setHistoryError("Não foi possível carregar o histórico agora."); });
    return () => { active = false; };
  }, [loadHistory, meter.id]);

  function submitVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const name = formatFirmwareVersion(selected.version);
    onSubmit(
      hasCustomer
        ? { functionName: "proposeMeterFirmware", args: [meter.id, selected.version] }
        : { functionName: "setMeterFirmware", args: [meter.id, selected.version] },
      hasCustomer
        ? labels(`Enviando a proposta da versão ${name}`, mandatory ? `${securityUpdate ? "Atualização de segurança" : "Substituição obrigatória"} ${name} comunicada ao cliente. Ela poderá ser aplicada ao fim do aviso de ${SECURITY_UPDATE_NOTICE_DAYS} dias.` : `Proposta da versão ${name} enviada. A versão muda quando o cliente aprovar.`)
        : labels(`Definindo a versão ${name}`, `Versão ${name} definida. O medidor instala na próxima verificação.`)
    );
  }

  function submitInterval(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const seconds = parseReportIntervalMinutes(minutes);
    if (seconds === null) {
      setIntervalError("Informe de 1 a 10080 minutos (7 dias), ou deixe vazio para voltar ao padrão do medidor.");
      return;
    }
    const text = formatReportInterval(seconds).toLowerCase();
    onSubmit(
      hasCustomer
        ? { functionName: "proposeMeterReportInterval", args: [meter.id, seconds] }
        : { functionName: "setMeterReportInterval", args: [meter.id, seconds] },
      hasCustomer
        ? labels("Enviando a proposta de intervalo", `Proposta enviada (${text}). O intervalo muda quando o cliente aprovar.`)
        : labels("Definindo o intervalo de envio", `Intervalo definido (${text}).`)
    );
  }

  return (
    <Dialog
      description={<Badge tone={updateStateTones[state.kind]}>{updateStateLabels[state.kind]}</Badge>}
      onClose={onClose}
      open
      size="lg"
      title={`Firmware do medidor ${meterName}`}
    >
      <KeyValueList
        items={[
          { label: "Cliente", value: view.customer ? formatAddress(view.customer) : "Em instalação (sem cliente)" },
          { label: "Versão vigente", value: meter.firmwareVersion ? `${formatFirmwareVersion(meter.firmwareVersion)} · nível ${activeLevel}` : "Não definida" },
          { label: "Em execução no medidor", value: view.runningFirmwareVersion ? formatFirmwareVersion(view.runningFirmwareVersion) : "Ainda não informada" },
          { label: "Envio de leituras", value: formatReportInterval(view.reportIntervalSeconds) }
        ]}
      />

      {view.firmwareProposal.version !== 0n && (
        <Notice
          action={
            state.kind === "security-ready" ? (
              <Button
                disabled={disabled}
                onClick={() => onSubmit({ functionName: "enforceMeterFirmware", args: [meter.id] }, labels("Aplicando a atualização de segurança", "Atualização de segurança aplicada. O medidor instala na próxima verificação."))}
                size="sm"
                variant="primary"
              >
                Aplicar agora
              </Button>
            ) : undefined
          }
          title={`Versão ${formatFirmwareVersion(view.firmwareProposal.version)} proposta em ${formatDate(view.firmwareProposal.proposedAt)}`}
          tone={state.kind === "awaiting-customer" ? "info" : "warning"}
        >
          {proposed?.description && <p className="notes-preview">{proposed.description}</p>}
          {state.kind === "awaiting-customer" && "Aguardando aprovação do cliente. A versão vigente não muda enquanto ele não decidir."}
          {state.kind === "security-notice" && `Atualização de segurança: o cliente não pode recusá-la e ela poderá ser aplicada a partir de ${formatDate(view.firmwareProposal.enforceableAt)}, caso ele não aprove antes.`}
          {state.kind === "security-ready" && "O aviso terminou. Qualquer pessoa pode aplicar a atualização; o cliente também pode aprová-la."}
        </Notice>
      )}
      {view.intervalProposal.exists && (
        <Notice title={`Intervalo proposto em ${formatDate(view.intervalProposal.proposedAt)}`} tone="info">
          {formatReportInterval(view.intervalProposal.intervalSeconds)}. Aguardando aprovação do cliente.
        </Notice>
      )}
      {(view.firmwareProposal.version !== 0n || view.intervalProposal.exists) && (
        <div className="form-actions">
          <Button
            disabled={disabled}
            onClick={() => onSubmit({ functionName: "cancelMeterProposals", args: [meter.id] }, labels("Cancelando as propostas", "Propostas canceladas. Os valores vigentes continuam os mesmos."))}
            size="sm"
            variant="ghost"
          >
            Cancelar propostas
          </Button>
        </div>
      )}

      <form className="form-stack" onSubmit={submitVersion}>
        <h3 className="subheading">{hasCustomer ? "Propor nova versão" : "Definir versão"}</h3>
        <Field
          hint={hasCustomer
            ? "O cliente é notificado no portal dele e decide. Uma nova proposta substitui a anterior."
            : "Medidor sem cliente: a versão é aplicada diretamente."}
          id="meter-firmware"
          label="Versão"
        >
          <select onChange={(event) => setVersion(event.target.value)} value={version}>
            <option disabled value="">Selecione…</option>
            {options.map((firmware) => (
              <option disabled={firmware.securityVersion < activeLevel} key={firmware.version.toString()} value={firmware.version.toString()}>
                {formatFirmwareVersion(firmware.version)} · nível {firmware.securityVersion.toString()}
                {firmware.securityVersion < activeLevel ? " (abaixo do nível vigente)" : ""}
              </option>
            ))}
          </select>
        </Field>
        {selected && <p className="notes-preview">{selected.description}</p>}
        {mandatory && hasCustomer && (
          <Notice tone="warning">
            {securityUpdate ? "Atualização de segurança" : "A versão vigente está suspensa, então a substituta é obrigatória"}: o cliente não poderá recusar, e a versão poderá ser aplicada após {SECURITY_UPDATE_NOTICE_DAYS} dias de aviso.
          </Notice>
        )}
        {options.length === 0 && <Notice tone="warning">Nenhuma outra versão liberada. Registre e libere uma versão no catálogo.</Notice>}
        <div className="form-actions">
          <Button disabled={disabled || !selected} type="submit" variant="primary">{hasCustomer ? "Enviar proposta" : "Definir versão"}</Button>
        </div>
      </form>

      <form className="form-stack" onSubmit={submitInterval}>
        <h3 className="subheading">{hasCustomer ? "Propor intervalo de envio" : "Definir intervalo de envio"}</h3>
        <Field
          error={intervalError}
          hint={`Cada envio gera um registro no sistema. A fatura não muda: ela é calculada pelo consumo entre leituras. Vazio = padrão do medidor (24 h).`}
          id="meter-interval"
          label="Intervalo (minutos)"
        >
          <input inputMode="numeric" onChange={(event) => { setMinutes(event.target.value); setIntervalError(""); }} placeholder="1440" value={minutes} />
        </Field>
        <div className="form-actions">
          <Button disabled={disabled} type="submit">{hasCustomer ? "Enviar proposta" : "Definir intervalo"}</Button>
        </div>
      </form>

      <h3 className="subheading">Histórico do medidor</h3>
      {historyError && <p className="ui-muted">{historyError}</p>}
      {!history && !historyError && <p className="ui-muted">Carregando histórico…</p>}
      {history && history.length === 0 && <p className="ui-muted">Sem registros de firmware ou intervalo.</p>}
      {history && history.length > 0 && (
        <ol className="history-list">
          {history.slice(0, 30).map((event) => (
            <li key={`${event.hash}-${event.kind}`}>
              <time>{formatDate(event.timestamp)}</time>
              <span>{historyLabels[event.kind](event)}</span>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
