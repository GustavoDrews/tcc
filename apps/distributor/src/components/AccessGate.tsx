import type { ReactNode } from "react";
import { LoaderCircle, Wallet } from "lucide-react";
import { Button, LumenMark, ThemeToggle, formatAddress } from "@tcc/ui";
import type { AccessState } from "../blockchain/access";

type GateState = Exclude<AccessState, { kind: "authorized" }>;

interface AccessGateProps {
  access: GateState;
  expectedChainId: number;
  onConnect: () => void;
  onRetry: () => void;
  // Avisos que precisam sobreviver ao fechamento do painel (erro de carteira, transações já enviadas).
  notices?: ReactNode;
}

/** Tela única antes do painel: identifica o produto e conduz até uma carteira administradora válida. */
export function AccessGate({ access, expectedChainId, onConnect, onRetry, notices }: AccessGateProps) {
  const connect = (label: string) => (
    <Button icon={<Wallet aria-hidden size={16} />} onClick={onConnect} variant="primary">{label}</Button>
  );
  const content: { title: string; body: ReactNode; action?: ReactNode } = (() => {
    switch (access.kind) {
      case "config-error":
        return { title: "Configuração inválida", body: access.message };
      case "no-provider":
        return {
          title: "Nenhuma carteira encontrada",
          body: "Instale ou habilite uma extensão de carteira digital no navegador e recarregue a página."
        };
      case "disconnected":
        return {
          title: "Conecte a carteira administradora",
          body: "Cadastro de medidores, firmware, tarifa e cobranças ficam disponíveis depois que a carteira da distribuidora for verificada.",
          action: connect("Conectar carteira")
        };
      case "connecting":
        return { title: "Conectando…", body: "Escolha a conta na janela da carteira." };
      case "checking":
        return { title: "Verificando permissões…", body: <>Conta <code title={access.address}>{formatAddress(access.address)}</code></> };
      case "wrong-network":
        return {
          title: "Rede incorreta",
          body: <>A carteira está na rede #{access.chainId}. Selecione a rede do sistema (#{expectedChainId}) na carteira.</>
        };
      case "check-error":
        return {
          title: "Não foi possível verificar o acesso",
          body: access.message,
          action: <Button onClick={onRetry}>Tentar novamente</Button>
        };
      case "unauthorized":
        return {
          title: "Esta carteira não é a administradora do registro",
          body: (
            <>
              A conta <code title={access.address}>{formatAddress(access.address)}</code> não tem permissão para operar o
              portal. Troque para a carteira da distribuidora.
            </>
          ),
          action: connect("Trocar conta")
        };
    }
  })();
  const waiting = access.kind === "connecting" || access.kind === "checking";

  return (
    <main className="gate ui-entry">
      <ThemeToggle className="gate-theme" />
      <section aria-label="Lumen" className="ui-entry-brand">
        <div className="ui-entry-mark">
          <LumenMark size={40} variant="distributor" />
          <div><strong>Lumen</strong><span>Portal da Distribuidora</span></div>
        </div>
        <p className="ui-entry-claim">Medição auditável, do medidor à fatura.</p>
        <p className="ui-entry-note">Medidores, firmware, tarifa e cobranças. O painel abre somente para a carteira administradora do registro.</p>
      </section>
      <div className="ui-entry-main">
        <div aria-live="polite" className="gate-body">
          <h1>
            {waiting && <LoaderCircle aria-hidden className="ui-spin" size={22} />}
            {content.title}
          </h1>
          <p>{content.body}</p>
          {content.action && <div className="gate-action">{content.action}</div>}
        </div>
        {notices && <div className="notices">{notices}</div>}
      </div>
    </main>
  );
}
