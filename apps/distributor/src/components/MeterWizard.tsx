import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Clock, LoaderCircle, MinusCircle } from "lucide-react";
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  KeyValueList,
  Notice,
  Stepper,
  formatAddress,
  formatBytes32,
  formatDate
} from "@tcc/ui";
import type { AdminActions } from "../App";
import type { MeterView, RegistrySnapshot } from "../blockchain/registry";
import {
  emptyDraft,
  hasRecoverableFailure,
  isRegistrationComplete,
  planRegistration,
  runRegistration,
  stepLabels,
  stepOrder,
  validateCustomer,
  validateFirmware,
  validateIdentification,
  type DraftErrors,
  type RegistrationDraft,
  type RegistrationProgress,
  type StepStatus
} from "../meters/registration";

type WizardStep = "identification" | "firmware" | "customer" | "review";

const stepTitles: Record<WizardStep, string> = {
  identification: "Identificação",
  firmware: "Firmware",
  customer: "Cliente",
  review: "Revisão"
};

const phaseLabels: Record<string, string> = {
  preparing: "Simulando no contrato…",
  "awaiting-wallet": "Aguardando aprovação na carteira…",
  submitted: "Enviada, aguardando bloco…",
  confirming: "Aguardando confirmação…"
};

interface MeterWizardProps {
  open: boolean;
  snapshot: RegistrySnapshot;
  actions: AdminActions;
  disabled: boolean;
  // Modo retomada: medidor já registrado que ainda precisa de firmware (Concluir configuração).
  resume: MeterView | null;
  onClose: () => void;
}

export function MeterWizard({ open, snapshot, actions, disabled, resume, onClose }: MeterWizardProps) {
  const steps: WizardStep[] = resume ? ["firmware", "customer", "review"] : ["identification", "firmware", "customer", "review"];
  const [current, setCurrent] = useState(0);
  const [draft, setDraft] = useState<RegistrationDraft>(emptyDraft);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [progress, setProgress] = useState<RegistrationProgress | null>(null);
  const [running, setRunning] = useState(false);
  // Após falha definitiva no firmware (ex.: SecurityVersionRegression), permite trocar a versão mantendo o progresso.
  const [editingFirmware, setEditingFirmware] = useState(false);
  const runningRef = useRef(false);
  const authorized = snapshot.firmwareCatalog.authorized;

  useEffect(() => {
    if (!open) return;
    setCurrent(0);
    setErrors({});
    setProgress(null);
    setEditingFirmware(false);
    setDraft({ ...emptyDraft, customer: resume?.customer ?? "" });
  }, [open, resume]);

  const step = steps[current];
  const complete = progress !== null && isRegistrationComplete(progress);

  function validate(target: WizardStep): DraftErrors {
    if (target === "identification") return validateIdentification(draft, snapshot.meters.map((view) => view.meter.deviceId));
    if (target === "firmware") return validateFirmware(draft, authorized);
    if (target === "customer") return validateCustomer(draft);
    return {
      ...(resume ? {} : validateIdentification(draft, snapshot.meters.map((view) => view.meter.deviceId))),
      ...validateFirmware(draft, authorized),
      ...validateCustomer(draft)
    };
  }

  function next() {
    const found = validate(step);
    setErrors(found);
    if (Object.keys(found).length === 0) setCurrent(current + 1);
  }

  function update<K extends keyof RegistrationDraft>(key: K, value: string) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    if (errors[key]) setErrors((previous) => ({ ...previous, [key]: undefined }));
  }

  // Reaproveita o progresso anterior: etapas confirmadas não são reenviadas; falhas voltam à fila.
  function nextAttempt(): RegistrationProgress {
    if (!progress) return planRegistration(draft, resume?.meter.id ?? null);
    const plan = planRegistration(draft, progress.meterId);
    const keep = (status: StepStatus, fresh: StepStatus): StepStatus =>
      status.state === "confirmed" || (status.state === "failed" && status.failure.kind === "unknown-outcome") ? status : fresh;
    return {
      ...plan,
      identity: progress.identity,
      steps: {
        register: progress.steps.register,
        firmware: keep(progress.steps.firmware, plan.steps.firmware),
        customer: keep(progress.steps.customer, plan.steps.customer)
      }
    };
  }

  async function confirm() {
    if (runningRef.current || disabled) return;
    const found = validate("review");
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    runningRef.current = true;
    setEditingFirmware(false);
    setRunning(true);
    actions.setOperationRunning(true);
    try {
      const result = await runRegistration(nextAttempt(), {
        submit: actions.submit,
        findReceipt: actions.findReceipt,
        readMeterState: actions.readMeterState,
        onProgress: setProgress
      });
      setProgress(result);
    } finally {
      runningRef.current = false;
      setRunning(false);
      actions.setOperationRunning(false);
      void actions.refresh();
    }
  }

  const registeredId = progress?.meterId ?? resume?.meter.id ?? null;
  const failedStep = progress ? stepOrder.find((key) => progress.steps[key].state === "failed") : undefined;
  const firmwarePending = progress !== null && progress.meterId !== null && progress.steps.firmware.state !== "confirmed";
  const selectedFirmware = authorized.find((firmware) => firmware.version.toString() === draft.firmwareVersion);

  const footer = editingFirmware ? (
    <>
      <Button onClick={() => setEditingFirmware(false)} variant="ghost">Voltar ao resumo</Button>
      <Button disabled={disabled} onClick={() => void confirm()} variant="primary">Confirmar e enviar</Button>
    </>
  ) : complete ? (
    <Button onClick={onClose} variant="primary">Concluir</Button>
  ) : progress && !running ? (
    <>
      {failedStep === "firmware" && (
        <Button onClick={() => setEditingFirmware(true)}>Escolher outra versão</Button>
      )}
      <Button onClick={onClose} variant="ghost">Fechar e concluir depois</Button>
      <Button disabled={disabled} onClick={() => void confirm()} variant="primary">
        {hasRecoverableFailure(progress) ? "Tentar novamente" : "Enviar etapas pendentes"}
      </Button>
    </>
  ) : (
    <>
      <Button disabled={running} onClick={current === 0 ? onClose : () => setCurrent(current - 1)} variant="ghost">
        {current === 0 ? "Cancelar" : "Voltar"}
      </Button>
      {step === "review" ? (
        <Button disabled={disabled} loading={running} onClick={() => void confirm()} variant="primary">
          Confirmar e enviar
        </Button>
      ) : (
        <Button disabled={step === "firmware" && authorized.length === 0} onClick={next} variant="primary">Continuar</Button>
      )}
    </>
  );

  return (
    <Dialog
      description={resume
        ? `Medidor #${resume.meter.id} já está registrado; faltam etapas para ele aceitar leituras.`
        : "Os dados são gravados no contrato EnergyRegistry pela carteira owner."}
      dismissible={!running}
      footer={footer}
      onClose={onClose}
      open={open}
      size="lg"
      title={resume ? "Concluir configuração do medidor" : "Cadastrar medidor"}
    >
      <Stepper current={progress ? steps.length - 1 : current} steps={steps.map((key) => stepTitles[key])} />

      {disabled && !running && !complete && (
        <Notice tone="warning">Conecte a carteira owner na rede Anvil e aguarde transações em andamento para enviar.</Notice>
      )}

      {!progress && step === "identification" && (
        <div className="ui-form-grid">
          <Field error={errors.deviceId} hint="Gravado como bytes32 UTF-8 (até 32 bytes). Precisa ser único no contrato e igual ao configurado no firmware." id="wizard-device-id" label="Device ID" required>
            <input autoComplete="off" data-autofocus onChange={(event) => update("deviceId", event.target.value)} value={draft.deviceId} />
          </Field>
          <Field error={errors.deviceIdentity} hint="Identificador do dispositivo (bytes32 UTF-8, até 32 bytes)." id="wizard-identity" label="Identidade do dispositivo" required>
            <input autoComplete="off" onChange={(event) => update("deviceIdentity", event.target.value)} value={draft.deviceIdentity} />
          </Field>
        </div>
      )}

      {((!progress && step === "firmware") || editingFirmware) && (
        authorized.length === 0 ? (
          <EmptyState title="Nenhuma versão de firmware autorizada">
            O contrato não tem versão autorizada (getFirmwareVersions + getFirmware). Sem firmware autorizado o medidor
            não aceita leituras, então o cadastro não pode ser concluído. Registre e autorize uma versão
            (registerFirmware/authorizeFirmware, fora desta interface) e atualize os dados.
          </EmptyState>
        ) : (
          <fieldset className="choice-list">
            <legend>Versão de firmware <span className="ui-required" aria-hidden>*</span></legend>
            <p className="ui-muted">Apenas versões autorizadas no contrato. Versões revogadas não aparecem.</p>
            {authorized.map((firmware) => (
              <label className="choice" key={firmware.version.toString()}>
                <input
                  checked={draft.firmwareVersion === firmware.version.toString()}
                  name="firmware"
                  onChange={() => update("firmwareVersion", firmware.version.toString())}
                  type="radio"
                  value={firmware.version.toString()}
                />
                <span>
                  <strong>Versão {firmware.version.toString()}</strong>
                  <small>securityVersion {firmware.securityVersion.toString()} · hash <code>{formatBytes32(firmware.firmwareHash)}</code> · registrada em {formatDate(firmware.registeredAt)}</small>
                </span>
              </label>
            ))}
            {errors.firmwareVersion && <small className="ui-field-error" role="alert">{errors.firmwareVersion}</small>}
            {resume && resume.meter.firmwareVersion !== 0n && (
              <p className="ui-muted">O contrato rejeita versões com securityVersion menor que a atual (SecurityVersionRegression).</p>
            )}
          </fieldset>
        )
      )}

      {!progress && step === "customer" && (
        <Field error={errors.customer} hint="Sem cliente o medidor pode receber leituras, mas não pode ser cobrado." id="wizard-customer" label="Carteira do cliente">
          <input autoComplete="off" data-autofocus onChange={(event) => update("customer", event.target.value)} placeholder="0x…" value={draft.customer} />
        </Field>
      )}

      {!progress && step === "review" && (
        <div className="review">
          <KeyValueList
            items={[
              ...(resume
                ? [{ label: "Medidor", value: `#${resume.meter.id}` }]
                : [
                    { label: "Device ID", value: draft.deviceId.trim(), mono: true },
                    { label: "Identidade", value: draft.deviceIdentity.trim(), mono: true }
                  ]),
              { label: "Firmware", value: selectedFirmware ? `Versão ${selectedFirmware.version} (securityVersion ${selectedFirmware.securityVersion})` : "—" },
              { label: "Cliente", value: draft.customer.trim() ? formatAddress(draft.customer.trim()) : "Não associado" }
            ]}
          />
          <h3 className="subheading">Transações que serão solicitadas à carteira</h3>
          <ol className="tx-plan">
            {!resume && <li>{stepLabels.register}</li>}
            <li>{stepLabels.firmware}</li>
            {draft.customer.trim() && <li>{stepLabels.customer}</li>}
          </ol>
          <Notice tone="info">
            Cada etapa é uma transação independente e não atômica. Se uma falhar, as confirmadas permanecem on-chain e
            a operação pode ser retomada sem registrar o medidor de novo.
          </Notice>
        </div>
      )}

      {progress && !editingFirmware && (
        <div className="review">
          <ol className="step-status">
            {stepOrder.map((key) => (
              <StepRow key={key} label={stepLabels[key]} status={progress.steps[key]} />
            ))}
          </ol>
          {complete ? (
            <Notice title={`Medidor #${registeredId} registrado e configurado`} tone="success">
              Firmware atribuído on-chain. O medidor só passa a operacional depois do enrollment do dispositivo
              (provisionamento da chave pública pelo Oracle).
            </Notice>
          ) : running ? null : firmwarePending ? (
            <Notice title={`Medidor #${registeredId} registrado, pendente de configuração`} tone="warning">
              O firmware não foi atribuído; até isso acontecer o contrato rejeita as leituras deste medidor
              (FirmwareNotAuthorized). Você pode tentar novamente agora ou depois, pela ação “Concluir configuração”.
            </Notice>
          ) : failedStep ? (
            <Notice tone="danger">A etapa falhou antes de qualquer alteração no contrato. Os dados preenchidos foram mantidos.</Notice>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function StepRow({ label, status }: { label: string; status: StepStatus }) {
  const icon = status.state === "confirmed" ? <CircleCheck className="tone-success" size={18} />
    : status.state === "failed" ? <CircleX className="tone-danger" size={18} />
    : status.state === "running" ? <LoaderCircle className="ui-spin tone-info" size={18} />
    : status.state === "skipped" ? <MinusCircle className="ui-muted" size={18} />
    : <Clock className="ui-muted" size={18} />;
  const detail = status.state === "confirmed" ? (status.note ?? "Confirmada on-chain")
    : status.state === "failed" ? status.failure.message
    : status.state === "running" ? phaseLabels[status.phase]
    : status.state === "skipped" ? "Não aplicável"
    : "Aguardando";
  const hash = status.state === "confirmed" || status.state === "running" ? status.hash : status.state === "failed" ? status.failure.hash : undefined;
  return (
    <li data-state={status.state}>
      <span aria-hidden>{icon}</span>
      <div>
        <strong>{label}</strong>
        <span>{detail}</span>
        {hash && <code title={hash}>{formatBytes32(hash)}</code>}
      </div>
    </li>
  );
}
