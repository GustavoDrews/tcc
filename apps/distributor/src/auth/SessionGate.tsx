import type { ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { LumenMark, ThemeToggle } from "@tcc/ui";
import { ChangePasswordPage } from "../pages/ChangePassword";
import { LoginPage } from "../pages/Login";
import { useSession } from "./session";

/** Só deixa passar quem tem sessão válida e já trocou a senha provisória. O resto do portal nem é montado. */
export function SessionGate({ children }: { children: ReactNode }) {
  const { state } = useSession();
  if (state.status === "loading") {
    return (
      <main className="gate ui-entry">
        <ThemeToggle className="gate-theme" />
        <section aria-label="Lumen" className="ui-entry-brand">
          <div className="ui-entry-mark">
            <LumenMark size={40} variant="distributor" />
            <div><strong>Lumen</strong><span>Portal da Distribuidora</span></div>
          </div>
        </section>
        <div className="ui-entry-main">
          <div aria-live="polite" className="gate-body">
            <h1><LoaderCircle aria-hidden className="ui-spin" size={22} />Verificando sessão…</h1>
          </div>
        </div>
      </main>
    );
  }
  if (state.status === "anonymous") return <LoginPage notice={state.notice} />;
  if (state.user.mustChangePassword) return <ChangePasswordPage />;
  return <>{children}</>;
}
