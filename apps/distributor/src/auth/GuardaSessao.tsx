import type { ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { MarcaLumen, AlternarTema } from "@tcc/ui";
import { PaginaTrocarSenha } from "../pages/TrocarSenha";
import { PaginaLogin } from "../pages/Login";
import { useSessao } from "./sessao";

/** Só deixa passar quem tem sessão válida e já trocou a senha provisória. O resto do portal nem é montado. */
export function GuardaSessao({ children }: { children: ReactNode }) {
  const { estado } = useSessao();
  if (estado.status === "carregando") {
    return (
      <main className="guarda ui-lancamento">
        <AlternarTema className="guarda-tema" />
        <section aria-label="Lumen" className="ui-lancamento-marca">
          <div className="ui-lancamento-simbolo">
            <MarcaLumen size={40} variante="distribuidora" />
            <div><strong>Lumen</strong><span>Portal da Distribuidora</span></div>
          </div>
        </section>
        <div className="ui-lancamento-principal">
          <div aria-live="polite" className="guarda-corpo">
            <h1><LoaderCircle aria-hidden className="ui-girar" size={22} />Verificando sessão…</h1>
          </div>
        </div>
      </main>
    );
  }
  if (estado.status === "anonimo") return <PaginaLogin aviso={estado.aviso} />;
  if (estado.usuario.precisaTrocarSenha) return <PaginaTrocarSenha />;
  return <>{children}</>;
}
