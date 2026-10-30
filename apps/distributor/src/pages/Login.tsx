import { useState, type FormEvent } from "react";
import { LogIn } from "lucide-react";
import { Button, Field, LumenMark, Notice, ThemeToggle } from "@tcc/ui";
import { ApiError } from "../auth/api";
import { useSession } from "../auth/session";

const notices = {
  expired: "Sua sessão terminou (inatividade, prazo ou revogação). Entre de novo para continuar.",
  "logged-out": "Você saiu do portal."
} as const;

export function loginErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "invalid_credentials") return "Usuário ou senha inválidos.";
    if (error.code === "too_many_attempts") return "Muitas tentativas. Aguarde alguns minutos e tente de novo.";
    if (error.status === 0) return error.message;
    if (error.status >= 500) return "O servidor não conseguiu atender agora. Tente de novo em instantes.";
  }
  return "Não foi possível entrar. Tente de novo.";
}

/** Tela de entrada do portal: usuário e senha. Não usa carteira: a carteira só entra em operações de governança. */
export function LoginPage({ notice }: { notice?: keyof typeof notices }) {
  const { login } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await login(username.trim(), password);
    } catch (failure) {
      setError(loginErrorMessage(failure));
      setPassword("");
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
        <p className="ui-entry-claim">Medição auditável, do medidor à fatura.</p>
        <p className="ui-entry-note">Medidores, cobranças e relatórios. O acesso é por usuário e senha, com permissões por perfil.</p>
      </section>
      <div className="ui-entry-main">
        <form aria-label="Entrar" className="gate-body login-form" noValidate onSubmit={(event) => void submit(event)}>
          <h1>Entrar no portal</h1>
          {notice && !error && <Notice tone="info">{notices[notice]}</Notice>}
          {error && <Notice tone="danger">{error}</Notice>}
          <Field id="login-username" label="Usuário" required>
            <input
              autoComplete="username"
              autoFocus
              maxLength={64}
              onChange={(event) => setUsername(event.target.value)}
              spellCheck={false}
              value={username}
            />
          </Field>
          <Field id="login-password" label="Senha" required>
            <input
              autoComplete="current-password"
              maxLength={256}
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              value={password}
            />
          </Field>
          <div className="gate-action">
            <Button disabled={!username.trim() || !password} icon={<LogIn aria-hidden size={16} />} loading={busy} type="submit" variant="primary">
              Entrar
            </Button>
          </div>
        </form>
      </div>
    </main>
  );
}
