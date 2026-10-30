import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { Button, Field, LumenMark, Notice, ThemeToggle } from "@tcc/ui";
import { ApiError } from "../auth/api";
import { useSession } from "../auth/session";

const MIN_LENGTH = 12;

export function changePasswordError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "invalid_current_password") return "A senha atual está incorreta.";
    if (error.code === "weak_password") return error.message;
    if (error.code === "too_many_attempts") return "Muitas tentativas. Aguarde alguns minutos e tente de novo.";
    if (error.status === 0) return error.message;
  }
  return "Não foi possível trocar a senha. Tente de novo.";
}

/** Primeiro acesso (ou senha redefinida pelo administrador): a senha provisória precisa ser trocada antes de tudo. */
export function ChangePasswordPage() {
  const { state, changePassword, logout } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const username = state.status === "authenticated" ? state.user.username : "";

  const problem = next && next.length < MIN_LENGTH
    ? `Use pelo menos ${MIN_LENGTH} caracteres.`
    : confirmation && confirmation !== next ? "A confirmação não confere com a nova senha." : "";
  const ready = Boolean(current && next.length >= MIN_LENGTH && confirmation === next);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      await changePassword(current, next);
    } catch (failure) {
      setError(changePasswordError(failure));
      setBusy(false);
    }
  }

  return (
    <main className="gate ui-entry">
      <ThemeToggle className="gate-theme" />
      <section aria-label="Lumen" className="ui-entry-brand">
        <div className="ui-entry-mark">
          <LumenMark size={40} variant="distributor" />
          <div><strong>Lumen</strong><span>Portal da Distribuidora</span></div>
        </div>
        <p className="ui-entry-note">Conta <code>{username}</code>. Por segurança, a senha provisória precisa ser trocada agora.</p>
      </section>
      <div className="ui-entry-main">
        <form aria-label="Trocar a senha" className="gate-body login-form" noValidate onSubmit={(event) => void submit(event)}>
          <h1>Defina a sua senha</h1>
          {error && <Notice tone="danger">{error}</Notice>}
          <Field id="current-password" label="Senha provisória" required>
            <input autoComplete="current-password" maxLength={256} onChange={(event) => setCurrent(event.target.value)} type="password" value={current} />
          </Field>
          <Field hint={`Pelo menos ${MIN_LENGTH} caracteres; uma frase longa vale mais que símbolos.`} id="new-password" label="Nova senha" required>
            <input autoComplete="new-password" maxLength={128} onChange={(event) => setNext(event.target.value)} type="password" value={next} />
          </Field>
          <Field error={problem || undefined} id="confirm-password" label="Repita a nova senha" required>
            <input autoComplete="new-password" maxLength={128} onChange={(event) => setConfirmation(event.target.value)} type="password" value={confirmation} />
          </Field>
          <div className="gate-action">
            <Button disabled={!ready} icon={<KeyRound aria-hidden size={16} />} loading={busy} type="submit" variant="primary">
              Salvar nova senha
            </Button>
            <Button onClick={() => void logout()} variant="ghost">Sair</Button>
          </div>
        </form>
      </div>
    </main>
  );
}
