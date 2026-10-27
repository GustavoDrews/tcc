import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRegistryPublicClient } from "./blockchain/clients";
import { resolveBlockchainConfig, type BlockchainConfig } from "./blockchain/config";
import { sameAddress } from "./blockchain/customer";
import {
  assertRegistryDeployed,
  findBillPaymentTx,
  loadCustomerContext,
  loadReadingRecords,
  loadUpdateHistory,
  submitBillPayment,
  submitMeterDecision,
  type CustomerContext,
  type MeterDecision
} from "./blockchain/registry";
import {
  applyAccountsChanged,
  connectWalletWithAccountPicker,
  detectAuthorizedWallet,
  type ConnectedWallet
} from "./blockchain/wallet";
import { TransactionRevertedError, contractErrorMessage } from "./blockchain/errors";
import { buildStatement } from "./bills/statement";
import { BillStatement } from "./components/BillStatement";
import { Bills } from "./pages/Bills";
import { Consumption } from "./pages/Consumption";
import { Home } from "./pages/Home";
import { MyMeters } from "./pages/MyMeters";
import { Records } from "./pages/Records";
import { Updates } from "./pages/Updates";
import { pendingDecisionCount } from "./updates/updates";
import type { Bill } from "@tcc/types/src/index";
import type { Address, Hash } from "viem";
import { Blocks, ChartColumn, CloudDownload, Gauge, House, ReceiptText, RefreshCw, Wallet } from "lucide-react";
import { Button, EmptyState, LumenMark, ThemeToggle, Notice, TxStatus, formatAddress, isTransactionInFlight, nowSeconds, usePathRoute, type TransactionState } from "@tcc/ui";

type Page = "home" | "consumption" | "bills" | "meter" | "records" | "updates";

const CHAIN_ID = 31337;
const paths: Record<Page, string> = { home: "/", consumption: "/consumo", bills: "/cobrancas", meter: "/medidor", records: "/registros", updates: "/atualizacoes" };
const navigation = [
  { id: "home", label: "Início", icon: House },
  { id: "consumption", label: "Consumo", icon: ChartColumn },
  { id: "bills", label: "Cobranças", icon: ReceiptText },
  { id: "meter", label: "Medidor", icon: Gauge },
  { id: "records", label: "Registros", icon: Blocks },
  { id: "updates", label: "Atualizações", icon: CloudDownload }
] as const satisfies ReadonlyArray<{ id: Page; label: string; icon: unknown }>;

type TxLabels = Partial<Record<"awaiting-wallet" | "preparing" | "submitted" | "confirming" | "confirmed", string>>;

const paymentLabels: TxLabels = { "awaiting-wallet": "Aguardando aprovação do pagamento na carteira…", confirmed: "Pagamento confirmado." };

const decisionLabels: Record<MeterDecision, TxLabels & { failure: string }> = {
  approveMeterFirmware: { "awaiting-wallet": "Confirme a aprovação da atualização na sua carteira…", confirming: "Registrando sua aprovação…", confirmed: "Atualização aprovada. O medidor instala a nova versão em alguns minutos.", failure: "Não foi possível registrar a aprovação." },
  rejectMeterFirmware: { "awaiting-wallet": "Confirme a recusa na sua carteira…", confirming: "Registrando sua recusa…", confirmed: "Atualização recusada. Seu medidor continua na versão atual.", failure: "Não foi possível registrar a recusa." },
  enforceMeterFirmware: { "awaiting-wallet": "Confirme a aplicação na sua carteira…", confirming: "Aplicando a atualização de segurança…", confirmed: "Atualização de segurança aplicada. O medidor instala em alguns minutos.", failure: "Não foi possível aplicar a atualização." },
  approveMeterReportInterval: { "awaiting-wallet": "Confirme a nova frequência na sua carteira…", confirming: "Registrando sua aprovação…", confirmed: "Nova frequência de envio aprovada.", failure: "Não foi possível registrar a aprovação." },
  rejectMeterReportInterval: { "awaiting-wallet": "Confirme a recusa na sua carteira…", confirming: "Registrando sua recusa…", confirmed: "Proposta recusada. A frequência de envio continua a mesma.", failure: "Não foi possível registrar a recusa." },
  acceptMeterCustomerChange: { "awaiting-wallet": "Confirme a transferência na sua carteira…", confirming: "Registrando a transferência…", confirmed: "Transferência aceita. O medidor passou para a nova carteira.", failure: "Não foi possível registrar a transferência." }
};

function messageFromError(error: unknown): string {
  const contract = contractErrorMessage(error);
  if (contract) return contract;
  if (error && typeof error === "object" && "shortMessage" in error && typeof error.shortMessage === "string") {
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

export default function App() {
  const { page, navigate, link } = usePathRoute(paths);
  const [statementBill, setStatementBill] = useState<Bill | null>(null);
  const [paymentTx, setPaymentTx] = useState<{ billId: bigint; hash: Hash | null } | null>(null);
  const [config, setConfig] = useState<BlockchainConfig | null>(null);
  const [configError, setConfigError] = useState("");
  const [publicClient, setPublicClient] = useState<ReturnType<typeof createRegistryPublicClient> | null>(null);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [walletError, setWalletError] = useState("");
  const [context, setContext] = useState<CustomerContext | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [transaction, setTransaction] = useState<TransactionState>({ phase: "idle" });
  const [transactionLabels, setTransactionLabels] = useState<TxLabels>(paymentLabels);

  const walletRef = useRef<ConnectedWallet | null>(null);
  const loadSequence = useRef(0);
  walletRef.current = wallet;

  useEffect(() => {
    try {
      const resolved = resolveBlockchainConfig(
        import.meta.env.VITE_ANVIL_RPC_URL,
        import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS
      );
      setConfig(resolved);
      setPublicClient(createRegistryPublicClient(resolved));
    } catch (error) {
      setConfigError(messageFromError(error));
    }
  }, []);

  useEffect(() => {
    const provider = window.ethereum;
    if (!provider) return;

    const handleChainChanged = (chainId: string) => {
      setWallet((current) => current ? { ...current, chainId: Number(chainId) } : current);
    };
    const handleAccountsChanged = (accounts: string[]) => {
      try {
        setWalletError("");
        setTransaction({ phase: "idle" });
        setWallet((current) => applyAccountsChanged(current, accounts));
      } catch (error) {
        setWalletError(messageFromError(error));
      }
    };

    void detectAuthorizedWallet(provider)
      .then((detected) => setWallet((current) => current ?? detected))
      .catch(() => undefined);

    provider.on("chainChanged", handleChainChanged);
    provider.on("accountsChanged", handleAccountsChanged);
    return () => {
      provider.removeListener("chainChanged", handleChainChanged);
      provider.removeListener("accountsChanged", handleAccountsChanged);
    };
  }, []);

  const account = wallet?.address;
  const onLocalNetwork = wallet?.chainId === CHAIN_ID;

  const loadContext = useCallback(async () => {
    if (!config || !publicClient || !account || !onLocalNetwork) return;
    const sequence = ++loadSequence.current;
    setLoading(true);
    setLoadError("");
    try {
      await assertRegistryDeployed(publicClient, config);
      const loaded = await loadCustomerContext(publicClient, config, account);
      if (sequence === loadSequence.current) setContext(loaded);
    } catch (error) {
      if (sequence === loadSequence.current) setLoadError(messageFromError(error));
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [config, publicClient, account, onLocalNetwork]);

  useEffect(() => {
    setLoadError("");
    if (!account || !onLocalNetwork) setLoading(false);
    void loadContext();
    return () => {
      loadSequence.current += 1;
    };
  }, [loadContext, account, onLocalNetwork]);

  // Nunca exibir dados carregados para uma conta anterior.
  const visibleContext = useMemo(
    () => context && account && sameAddress(context.account, account) ? context : null,
    [context, account]
  );

  async function connectWallet() {
    const provider = window.ethereum;
    if (!provider) {
      setWalletError("Nenhuma carteira digital encontrada no navegador. Instale ou habilite uma extensão de carteira.");
      return;
    }
    try {
      setWalletError("");
      setWallet(await connectWalletWithAccountPicker(provider));
      setTransaction({ phase: "idle" });
    } catch (error) {
      setWalletError(messageFromError(error));
    }
  }

  async function payBill(bill: Bill) {
    const payer = walletRef.current;
    const provider = window.ethereum;
    if (paying) return;
    if (!config || !publicClient || !payer || !provider) {
      setTransaction({ phase: "error", message: "Não foi possível realizar o pagamento. Conecte sua carteira." });
      return;
    }
    if (payer.chainId !== CHAIN_ID) {
      setTransaction({ phase: "error", message: "Conecte sua carteira à rede do sistema para pagar." });
      return;
    }

    // Só atualiza o feedback se a conta que iniciou o pagamento ainda for a conta ativa.
    const stillPayer = () => sameAddress(walletRef.current?.address, payer.address);
    setTransactionLabels(paymentLabels);
    setTransaction({ phase: "preparing" });
    let submittedHash: Hash | undefined;
    try {
      const result = await submitBillPayment(
        publicClient,
        config,
        payer.address,
        provider,
        bill.id,
        (hash) => {
          submittedHash = hash;
          if (stillPayer()) setTransaction({ phase: "submitted", hash });
        },
        () => {
          if (submittedHash && stillPayer()) setTransaction({ phase: "confirming", hash: submittedHash });
        },
        () => {
          if (stillPayer()) setTransaction({ phase: "awaiting-wallet" });
        }
      );
      if (stillPayer()) setTransaction({ phase: "confirmed", hash: result.hash });
    } catch (error) {
      if (stillPayer()) {
        setTransaction(error instanceof TransactionRevertedError
          ? { phase: "reverted", hash: error.hash, message: "O pagamento não foi aceito." }
          : {
              phase: "error",
              message: `Não foi possível realizar o pagamento. ${messageFromError(error)}`,
              ...(submittedHash ? { hash: submittedHash } : {})
            });
      }
    } finally {
      void loadContext();
    }
  }

  async function decide(decision: MeterDecision, meterId: bigint, proposed: bigint | Address) {
    const owner = walletRef.current;
    const provider = window.ethereum;
    if (isTransactionInFlight(transaction)) return;
    if (!config || !publicClient || !owner || !provider || owner.chainId !== CHAIN_ID) {
      setTransaction({ phase: "error", message: "Conecte sua carteira à rede do sistema para continuar." });
      return;
    }
    const stillOwner = () => sameAddress(walletRef.current?.address, owner.address);
    const { failure, ...labels } = decisionLabels[decision];
    setTransactionLabels(labels);
    setTransaction({ phase: "preparing" });
    let submittedHash: Hash | undefined;
    try {
      const hash = await submitMeterDecision(publicClient, config, owner.address, provider, decision, meterId, proposed, (phase) => {
        if (phase.phase !== "awaiting-wallet") submittedHash = phase.hash;
        if (stillOwner()) setTransaction(phase);
      });
      if (stillOwner()) setTransaction({ phase: "confirmed", hash });
    } catch (error) {
      if (stillOwner()) {
        setTransaction(error instanceof TransactionRevertedError
          ? { phase: "reverted", hash: error.hash, message: failure }
          : { phase: "error", message: `${failure} ${messageFromError(error)}`, ...(submittedHash ? { hash: submittedHash } : {}) });
      }
    } finally {
      void loadContext();
    }
  }

  const loadHistory = useCallback(async (meterId: bigint) => {
    if (!publicClient || !config) return [];
    return loadUpdateHistory(publicClient, config, meterId);
  }, [publicClient, config]);

  // Sem cliente RPC lança erro: uma lista vazia seria lida como "registros não localizados".
  const loadRecords = useCallback(async (meterId: bigint) => {
    if (!publicClient || !config) throw new Error("Serviço da rede ainda não configurado.");
    return loadReadingRecords(publicClient, config, meterId);
  }, [publicClient, config]);

  useEffect(() => {
    if (!statementBill?.paid || !publicClient || !config) return;
    let active = true;
    const billId = statementBill.id;
    findBillPaymentTx(publicClient, config, billId)
      .catch(() => null)
      .then((hash) => { if (active) setPaymentTx({ billId, hash }); });
    return () => { active = false; };
  }, [statementBill, publicClient, config]);

  const paying = isTransactionInFlight(transaction);
  const pending = visibleContext ? pendingDecisionCount(visibleContext.meters) : 0;
  const statement = statementBill && visibleContext && config
    ? buildStatement(statementBill, visibleContext.meters, { registryAddress: config.registryAddress, chainId: CHAIN_ID }, nowSeconds())
    : null;

  return (
    <div className="shell">
      <header className="appbar">
        <div className="appbar-inner">
          <div className="brand">
            <LumenMark size={30} variant="client" />
            <div><strong>Lumen</strong><span>Cliente</span></div>
          </div>
          {wallet && <nav aria-label="Navegação principal" className="topnav">
            {navigation.map(({ id, label, icon: Icon }) => (
              <a {...link(id)} aria-current={page === id ? "page" : undefined} className="topnav-item" key={id}>
                <Icon aria-hidden size={18} strokeWidth={1.75} />
                <span>{label}</span>
                {id === "updates" && pending > 0 && <span aria-label={`${pending} pendente(s)`} className="nav-count">{pending}</span>}
              </a>
            ))}
          </nav>}
          <div className="wallet-area">
            <ThemeToggle />
            {wallet ? (
              <>
                <Button
                  aria-label="Atualizar dados"
                  disabled={loading || !onLocalNetwork}
                  icon={<RefreshCw aria-hidden className={loading ? "ui-spin" : undefined} size={15} />}
                  onClick={() => void loadContext()}
                  size="sm"
                  variant="ghost"
                />
                <button className="wallet-chip" onClick={() => void connectWallet()} title={`${wallet.address} · clique para trocar de conta`} type="button">
                  <span className={`network-dot ${onLocalNetwork ? "network-ok" : "network-bad"}`} aria-hidden />
                  <code>{formatAddress(wallet.address)}</code>
                </button>
              </>
            ) : null}
          </div>
        </div>
      </header>

      <main className="content">
        <div className="notices">
          {configError && <Notice title="Configuração inválida" tone="danger">{configError}</Notice>}
          {walletError && <Notice tone="danger">{walletError}</Notice>}
          {wallet && !onLocalNetwork && (
            <Notice title="Rede incorreta" tone="warning">A carteira está conectada a outra rede. Selecione a rede do sistema (#{CHAIN_ID}) na sua carteira.</Notice>
          )}
          {loadError && (
            <Notice action={<Button onClick={() => void loadContext()} size="sm">Tentar novamente</Button>} title="Não foi possível carregar seus dados" tone="danger">
              {loadError}
            </Notice>
          )}
          {visibleContext && pending > 0 && page !== "updates" && (
            <Notice
              action={<Button onClick={() => navigate("updates")} size="sm">Ver atualizações</Button>}
              title={`${pending} mudança(s) no seu medidor aguardando sua decisão`}
              tone="info"
            >
              A distribuidora propôs mudanças no software ou na frequência de envio do seu medidor. Nada muda sem a sua aprovação, exceto correções de segurança após o aviso.
            </Notice>
          )}
          <TxStatus
            labels={transactionLabels}
            onDismiss={() => setTransaction({ phase: "idle" })}
            state={transaction}
          />
        </div>

        {!wallet && (
          <div className="welcome ui-entry">
            <section aria-label="Lumen" className="ui-entry-brand">
              <div className="ui-entry-mark">
                <LumenMark size={40} variant="distributor" />
                <div><strong>Lumen</strong><span>Portal do Cliente</span></div>
              </div>
              <p className="ui-entry-claim">Sua energia, medida e registrada.</p>
              <p className="ui-entry-note">Cada leitura do medidor é assinada pelo próprio dispositivo e fica registrada para conferência.</p>
            </section>
            <section className="ui-entry-main">
              <h1>Conecte a carteira associada ao seu medidor</h1>
              <p>Acompanhe seu consumo, consulte cobranças e faça pagamentos com segurança.</p>
              <Button icon={<Wallet aria-hidden size={16} />} onClick={() => void connectWallet()} variant="primary">Conectar carteira</Button>
            </section>
          </div>
        )}
        {wallet && onLocalNetwork && !visibleContext && !loadError && (
          <p aria-live="polite" className="ui-muted loading-line">Carregando seus dados…</p>
        )}
        {wallet && onLocalNetwork && visibleContext && (
          <>
            {page === "home" && (
              <Home
                chainId={CHAIN_ID}
                context={visibleContext}
                onNavigate={navigate}
                onPay={(bill) => void payBill(bill)}
                onStatement={setStatementBill}
                paying={paying}
                wallet={wallet}
              />
            )}
            {page === null && (
              <EmptyState action={<a className="ui-link-button" {...link("home")}>Ir para o início</a>} title="Página não encontrada">
                O endereço acessado não corresponde a nenhuma tela do portal.
              </EmptyState>
            )}
            {page === "consumption" && <Consumption meters={visibleContext.meters} />}
            {page === "bills" && (
              <Bills
                bills={visibleContext.bills}
                chainId={CHAIN_ID}
                meters={visibleContext.meters}
                onPay={(bill) => void payBill(bill)}
                onStatement={setStatementBill}
                paying={paying}
                wallet={wallet}
              />
            )}
            {page === "meter" && <MyMeters meters={visibleContext.meters} />}
            {page === "records" && <Records loadRecords={loadRecords} meters={visibleContext.meters} />}
            {page === "updates" && (
              <Updates busy={paying} loadHistory={loadHistory} meters={visibleContext.meters} now={visibleContext.chainTimestamp} onDecide={(decision, meterId, proposed) => void decide(decision, meterId, proposed)} />
            )}
          </>
        )}
      </main>
      <BillStatement
        onClose={() => setStatementBill(null)}
        paymentTx={paymentTx?.billId === statementBill?.id ? paymentTx?.hash : null}
        statement={statement}
      />
      {config && <footer className="appfoot">Registro <code title={config.registryAddress}>{formatAddress(config.registryAddress)}</code> · Rede #{CHAIN_ID}</footer>}
    </div>
  );
}
