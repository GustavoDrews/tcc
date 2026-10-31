import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Clock, LoaderCircle, MinusCircle } from "lucide-react";
import {
  Button,
  CopyButton,
  Dialog,
  Field,
  KeyValueList,
  Notice,
  Stepper,
  formatAddress,
  formatBytes32
} from "@tcc/ui";
import type { AdminActions } from "../App";
import type { RegistrySnapshot } from "../blockchain/registry";
import { parseFirmwareVersion } from "../meters/firmware";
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

type WizardStep = "identification" | "customer" | "review";

const stepTitles: Record<WizardStep, string> = {
  identification: "Identificação",
  customer: "Cliente",
  review: "Revisão"
};

const phaseLabels: Record<string, string> = {
  preparing: "Validando…",
  "awaiting-wallet": "Aguardando aprovação…",
  submitted: "Enviada, aguardando confirmação…",
  confirming: "Aguardando confirmação…"
};

interface MeterWizardProps {
  open: boolean;
  snapshot: RegistrySnapshot;
  actions: AdminActions;
  disabled: boolean;
  onClose: () => void;
}

const steps: WizardStep[] = ["identification", "customer", "review"];

export function MeterWizard({ open, snapshot, actions, disabled, onClose }: MeterWizardProps) {
  const [current, setCurrent] = useState(0);
  const [draft, setDraft] = useState<RegistrationDraft>(emptyDraft);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [progress, setProgress] = useState<RegistrationProgress | null>(null);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setCurrent(0);
    setErrors({});
    setProgress(null);
    setDraft(emptyDraft);
  }, [open]);

  const step = steps[current];
  const complete = progress !== null && isRegistrationComplete(progress);

  function validate(target: WizardStep): DraftErrors {
    const registered = snapshot.meters.map((view) => view.meter.deviceId);
    if (target === "identification") return { ...validateIdentification(draft, registered), ...validateFirmware(draft) };
    if (target === "customer") return validateCustomer(draft);
    return { ...validateIdentification(draft, registered), ...validateFirmware(draft), ...validateCustomer(draft) };
  }

  function next() {
    const found = validate(step);
    setErrors(found);
    if (Object.keys(found).length === 0) setCurrent(current + 1);
  }

  // Só navega para etapas que existem neste fluxo; o rascunho é mantido.
  function goTo(target: WizardStep) {
    const index = steps.indexOf(target);
    if (index >= 0) setCurrent(index);
  }

  function update<K extends keyof RegistrationDraft>(key: K, value: string) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    if (errors[key]) setErrors((previous) => ({ ...previous, [key]: undefined }));
  }

  // Reaproveita o progresso anterior: etapas confirmadas não são reenviadas; falhas voltam à fila.
  function nextAttempt(): RegistrationProgress {
    if (!progress) return planRegistration(draft);
    const plan = planRegistration(draft, progress.meterId);
    const keep = (status: StepStatus, fresh: StepStatus): StepStatus =>
      status.state === "confirmed" || (status.state === "failed" && status.failure.kind === "unknown-outcome") ? status : fresh;
    return {
      ...plan,
      identity: progress.identity,
      steps: {
        register: progress.steps.register,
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

  const registeredId = progress?.meterId ?? null;
  const failedStep = progress ? stepOrder.find((key) => progress.steps[key].state === "failed") : undefined;
  // Registrado, mas a associação do cliente não entrou: o medidor existe e o cliente pode ser associado depois, pelos detalhes.
  const customerPending = progress !== null && progress.meterId !== null && progress.steps.customer.state !== "confirmed" && progress.steps.customer.state !== "skipped";
  const firmwareVersion = parseFirmwareVersion(draft.firmwareVersion);

  const footer = complete ? (
    <Button onClick={onClose} variant="primary">Concluir</Button>
  ) : progress && !running ? (
    <>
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
        <Button onClick={next} variant="primary">Continuar</Button>
      )}
    </>
  );

  return (
    <Dialog
      description="O portal registra o medidor e, se você informar, associa o cliente."
      dismissible={!running}
      footer={footer}
      onClose={onClose}
      open={open}
      size="lg"
      title="Cadastrar medidor"
    >
      <Stepper current={progress ? steps.length - 1 : current} steps={steps.map((key) => stepTitles[key])} />

      {disabled && !running && !complete && (
        <Notice tone="warning">Aguarde o fim das operações em andamento e o carregamento dos dados para enviar.</Notice>
      )}

      {!progress && step === "identification" && (
        <div className="ui-form-grid">
          <Field
            error={errors.deviceId}
            hint="Letras, números, “.”, “_” ou “-”; até 32 caracteres."
            id="wizard-device-id"
            info="Nome gravado no firmware do medidor (ex.: ESP32-001). Aparece no monitor serial ao ligar o aparelho e no certificado dele. Precisa ser idêntico e único: com outro valor, as leituras são recusadas."
            label="ID do dispositivo"
            required
          >
            <input autoComplete="off" data-autofocus onChange={(event) => update("deviceId", event.target.value)} placeholder="ESP32-001" value={draft.deviceId} />
          </Field>
          <Field
            error={errors.deviceIdentity}
            hint="Até 32 caracteres."
            id="wizard-identity"
            info="Campo administrativo livre, como número de série ou patrimônio. Não autentica o medidor: a chave dele é registrada depois, na ativação."
            label="Identidade do dispositivo"
            required
          >
            <input autoComplete="off" onChange={(event) => update("deviceIdentity", event.target.value)} value={draft.deviceIdentity} />
          </Field>
          <Field
            error={errors.firmwareVersion}
            hint="Formato 1.2.3."
            id="wizard-firmware"
            info="Versão gravada e certificada no medidor antes da instalação. É só informativa: o registro não a usa para aceitar leituras."
            label="Versão do firmware"
            required
          >
            <input autoComplete="off" onChange={(event) => update("firmwareVersion", event.target.value)} placeholder="1.5.0" value={draft.firmwareVersion} />
          </Field>
        </div>
      )}

      {!progress && step === "customer" && (
        <Field
          error={errors.customer}
          hint="Sem cliente, o medidor recebe leituras, mas não pode ser cobrado."
          id="wizard-customer"
          info="Endereço da carteira do cliente: começa com 0x e tem 42 caracteres. O cliente copia da própria carteira (ex.: MetaMask). As cobranças do medidor vão para este endereço."
          label="Carteira do cliente"
        >
          <input autoComplete="off" data-autofocus onChange={(event) => update("customer", event.target.value)} placeholder="0x…" value={draft.customer} />
        </Field>
      )}

      {!progress && step === "review" && (
        <div className="review">
          <div className="review-groups">
            <ReviewGroup
              items={[
                { label: "ID do dispositivo", value: draft.deviceId.trim(), mono: true },
                { label: "Identidade", value: draft.deviceIdentity.trim(), mono: true },
                { label: "Versão do firmware", value: firmwareVersion === null ? "—" : `${draft.firmwareVersion.trim().replace(/^v/, "")} (informativa)` }
              ]}
              onEdit={() => goTo("identification")}
              title={stepTitles.identification}
            />
            <ReviewGroup
              items={[{ label: "Carteira", value: draft.customer.trim() ? formatAddress(draft.customer.trim()) : "Não associado" }]}
              onEdit={() => goTo("customer")}
              title={stepTitles.customer}
            />
          </div>
          <h3 className="subheading">Operações que o portal vai registrar</h3>
          <ol className="tx-plan">
            <li>{stepLabels.register}</li>
            {draft.customer.trim() && <li>{stepLabels.customer}</li>}
          </ol>
          <Notice tone="info">
            Cada etapa é registrada separadamente. Se a associação do cliente falhar, o medidor continua registrado e o
            cliente pode ser associado depois, pelos detalhes do medidor.
          </Notice>
        </div>
      )}

      {progress && (
        <div className="review">
          <ol className="step-status">
            {stepOrder.map((key) => (
              <StepRow key={key} label={stepLabels[key]} status={progress.steps[key]} />
            ))}
          </ol>
          {complete ? (
            <Notice title={`Medidor #${registeredId} registrado`} tone="success">
              O medidor passa a operacional depois que o dispositivo for ativado.
            </Notice>
          ) : running ? null : customerPending && registeredId !== null ? (
            <Notice title={`Medidor #${registeredId} registrado, sem cliente associado`} tone="warning">
              O medidor está registrado, mas o cliente não foi associado. Você pode tentar novamente agora ou associar o
              cliente depois, pelos detalhes do medidor.
            </Notice>
          ) : failedStep ? (
            <Notice tone="danger">A etapa falhou e nada foi alterado. Os dados preenchidos foram mantidos.</Notice>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function ReviewGroup({ title, items, onEdit }: { title: string; items: Array<{ label: string; value: string; mono?: boolean }>; onEdit?: () => void }) {
  return (
    <section className="review-group">
      <div className="review-group-head">
        <h3>{title}</h3>
        {onEdit && <button aria-label={`Editar ${title.toLowerCase()}`} className="ui-link-button" onClick={onEdit} type="button">Editar</button>}
      </div>
      <KeyValueList items={items} />
    </section>
  );
}

function StepRow({ label, status }: { label: string; status: StepStatus }) {
  const icon = status.state === "confirmed" ? <CircleCheck className="tone-success" size={18} />
    : status.state === "failed" ? <CircleX className="tone-danger" size={18} />
    : status.state === "running" ? <LoaderCircle className="ui-spin tone-info" size={18} />
    : status.state === "skipped" ? <MinusCircle className="ui-muted" size={18} />
    : <Clock className="ui-muted" size={18} />;
  const detail = status.state === "confirmed" ? (status.note ?? "Confirmada")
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
        {hash && (
          <span className="step-hash">
            <code title={hash}>{formatBytes32(hash)}</code>
            <CopyButton value={hash} />
          </span>
        )}
      </div>
    </li>
  );
}
