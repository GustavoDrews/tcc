import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode
} from "react";
import { Check, CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { InfoTip } from "./InfoTip";

export type Tone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

export function Badge({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span className={`ui-badge ui-tone-${tone}`} title={title}>{children}</span>;
}

const noticeIcons = { info: Info, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert };

export function Notice({
  tone = "info",
  title,
  children,
  action
}: {
  tone?: "info" | "success" | "warning" | "danger";
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const Icon = noticeIcons[tone];
  return (
    <div className={`ui-notice ui-tone-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <Icon aria-hidden size={18} />
      <div className="ui-notice-body">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action && <div className="ui-notice-action">{action}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
  tone = "empty"
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  // "error": a lista não pôde ser carregada; não se confunde com "nada cadastrado".
  tone?: "empty" | "error";
}) {
  return (
    <div className={tone === "error" ? "ui-empty ui-empty-error" : "ui-empty"}>
      {icon && <div className="ui-empty-icon" aria-hidden>{icon}</div>}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Metric({
  label,
  value,
  hint,
  info,
  tone,
  size = "md"
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  info?: ReactNode;
  tone?: Tone;
  // "hero": o número que responde à pergunta principal da tela.
  size?: "md" | "hero";
}) {
  return (
    <div className={`ui-metric${tone ? ` ui-metric-${tone}` : ""}${size === "hero" ? " ui-metric-hero" : ""}`}>
      <span className="ui-metric-label">{label}{info && <InfoTip label={label}>{info}</InfoTip>}</span>
      <strong className="ui-metric-value">{value}</strong>
      {hint && <span className="ui-metric-hint">{hint}</span>}
    </div>
  );
}

/** Valor já formatado com unidade no fim ("184,000 kWh", "0.0128 ETH"): a unidade sai menor e em cinza. */
export function Quantity({ value }: { value: string }) {
  const split = value.lastIndexOf(" ");
  if (split <= 0) return <span className="ui-quantity">{value}</span>;
  return (
    <span className="ui-quantity">
      {value.slice(0, split)}{" "}
      <span className="ui-quantity-unit">{value.slice(split + 1)}</span>
    </span>
  );
}

export function PageHeader({
  title,
  description,
  actions
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="ui-page-header">
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="ui-page-actions">{actions}</div>}
    </header>
  );
}

export function Section({
  title,
  info,
  description,
  actions,
  children,
  flush = false
}: {
  title?: string;
  info?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  flush?: boolean;
}) {
  return (
    <section className={`ui-section${flush ? " ui-section-flush" : ""}`}>
      {(title || actions) && (
        <div className="ui-section-header">
          <div>
            {/* Ícone fora do h2: o nome do título continua só o texto. */}
            {title && <div className="ui-heading-row"><h2>{title}</h2>{info && <InfoTip label={title}>{info}</InfoTip>}</div>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="ui-section-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

interface FieldControlProps {
  id?: string;
  required?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

// O controle filho recebe id, required e aria-* para que label, ajuda e erro fiquem ligados ao campo.
export function Field({
  id,
  label,
  required = false,
  hint,
  info,
  error,
  children
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: ReactNode;
  // Explicação que não precisa ficar sempre à vista (o que é, onde encontrar); regra de formato fica no hint.
  info?: ReactNode;
  error?: string;
  children: ReactElement<FieldControlProps>;
}) {
  const describedBy = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const control = isValidElement(children)
    ? cloneElement(children, {
        id,
        required,
        "aria-invalid": Boolean(error) || undefined,
        "aria-describedby": describedBy
      })
    : children;
  return (
    <div className={`ui-field${error ? " ui-field-invalid" : ""}`}>
      <div className="ui-field-label">
        <label htmlFor={id}>
          {label}
          {required ? <span className="ui-required" aria-hidden> *</span> : <span className="ui-optional"> opcional</span>}
        </label>
        {info && <InfoTip label={label}>{info}</InfoTip>}
      </div>
      {control}
      {hint && <small className="ui-field-hint" id={`${id}-hint`}>{hint}</small>}
      {error && <small className="ui-field-error" id={`${id}-error`}>{error}</small>}
    </div>
  );
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="ui-stepper" aria-label="Etapas">
      {steps.map((step, index) => (
        <li
          aria-current={index === current ? "step" : undefined}
          className={index < current ? "ui-step-done" : index === current ? "ui-step-current" : undefined}
          key={step}
        >
          <span className="ui-step-index" aria-hidden>{index < current ? <Check size={12} strokeWidth={3} /> : index + 1}</span>
          <span className="ui-step-label">{step}</span>
          {index < current && <span className="ui-visually-hidden"> (concluída)</span>}
        </li>
      ))}
    </ol>
  );
}

export function KeyValueList({ items }: { items: Array<{ label: string; value: ReactNode; mono?: boolean; info?: ReactNode }> }) {
  return (
    <dl className="ui-kv">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}{item.info && <InfoTip label={item.label}>{item.info}</InfoTip>}</dt>
          <dd className={item.mono ? "ui-mono" : undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
