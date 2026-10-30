import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRegistryPublicClient } from "./blockchain/clients";
import { resolveBlockchainConfig, type BlockchainConfig } from "./blockchain/config";
import { sameAddress } from "./blockchain/customer";
import {
  assertRegistryDeployed,
  findBillPaymentTx,
  loadCustomerContext,
  loadReadingRecords,
  submitBillPayment,
  submitCustomerChangeAcceptance,
  type CustomerContext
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
import { pendingTransferCount } from "./transfer/transfer";
import type { Bill } from "@tcc/types/src/index";
import type { Address, Hash } from "viem";
import { Blocks, ChartColumn, Gauge, House, ReceiptText, RefreshCw, Wallet } from "lucide-react";
import { Button, EmptyState, LumenMark, Skeleton, ThemeToggle, Notice, TxStatus, formatAddress, isTransactionInFlight, nowSeconds, plural, usePageChrome, usePathRoute, type TransactionState } from "@tcc/ui";

type Page = "home" | "consumption" | "bills" | "meter" | "records";

const CHAIN_ID = 31337;
const paths: Record<Page, string> = { home: "/", consumption: "/consumo", bills: "/cobrancas", meter: "/medidor", records: "/registros" };
const navigation = [
  { id: "home", label: "Início", icon: House },
  { id: "consumption", label: "Consumo", icon: ChartColumn },
  { id: "bills", label: "Cobranças", icon: ReceiptText },
  { id: "meter", label: "Medidor", icon: Gauge },
  { id: "records", label: "Registros", icon: Blocks }
] as const satisfies ReadonlyArray<{ id: Page; label: string; icon: unknown }>;

type TxLabels = Partial<Record<"awaiting-wallet" | "preparing" | "submitted" | "confirming" | "confirmed", string>>;

const pageTitles: Record<Page, string> = { home: "Início", consumption: "Consumo", bills: "Cobranças", meter: "Medidor", records: "Registros" };

const paymentLabels: TxLabels = { "awaiting-wallet": "Confirme o pagamento na sua carteira…", confirmed: "Pagamento confirmado." };

const transferLabels: TxLabels & { failure: string } = {
  "awaiting-wallet": "Confirme a transferência na sua carteira…",
  confirming: "Registrando a transferência…",
  confirmed: "Transferência aceita. O medidor passou para a nova carteira.",
  failure: "Não foi possível registrar a transferência."
};

// A carteira recusar a operação é um caminho normal, não uma falha: o texto do viem/MetaMask vem em inglês.
function isWalletRejection(error: unknown): boolean {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const text = error instanceof Error ? error.message : "";
  return code === 4001 || /user rejected|user denied/i.test(text);
}

function messageFromError(error: unknown): string {
  const contract = contractErrorMessage(error);
  if (contract) return contract;
  if (isWalletRejection(error)) return "Você cancelou a operação na carteira.";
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
  usePageChrome(page, `${page ? pageTitles[page] : "Página não encontrada"} · Lumen Cliente`);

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
      setWalletError("Nenhuma carteira encontrada neste navegador. Instale uma extensão de carteira, como a MetaMask, e tente de novo.");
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
      setTransaction({ phase: "error", message: "Não foi possível pagar. Conecte sua carteira e tente de novo." });
      return;
    }
    if (payer.chainId !== CHAIN_ID) {
      setTransaction({ phase: "error", message: "Troque a carteira para a rede do sistema para pagar." });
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
          ? { phase: "reverted", hash: error.hash, message: "O registro não aceitou o pagamento. O valor não foi transferido." }
          : {
              phase: "error",
              message: `Não foi possível pagar. ${messageFromError(error)}`,
              ...(submittedHash ? { hash: submittedHash } : {})
            });
      }
    } finally {
      void loadContext();
    }
  }

  async function acceptTransfer(meterId: bigint, newCustomer: Address) {
    const owner = walletRef.current;
    const provider = window.ethereum;
    if (isTransactionInFlight(transaction)) return;
    if (!config || !publicClient || !owner || !provider || owner.chainId !== CHAIN_ID) {
      setTransaction({ phase: "error", message: "Troque a carteira para a rede do sistema para continuar." });
      return;
    }
    const stillOwner = () => sameAddress(walletRef.current?.address, owner.address);
    const { failure, ...labels } = transferLabels;
    setTransactionLabels(labels);
    setTransaction({ phase: "preparing" });
    let submittedHash: Hash | undefined;
    try {
      const hash = await submitCustomerChangeAcceptance(publicClient, config, owner.address, provider, meterId, newCustomer, (phase) => {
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
  const pending = visibleContext ? pendingTransferCount(visibleContext.meters) : 0;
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
                {id === "meter" && pending > 0 && <span aria-label={plural(pending, "pendente", "pendentes")} className="nav-count">{pending}</span>}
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
                <button className="wallet-chip" onClick={() => void connectWallet()} title={`${wallet.address} · toque para trocar de conta`} type="button">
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
          {configError && (
            <Notice title="Portal indisponível" tone="danger">
              O portal não está configurado corretamente. Avise a distribuidora.
              <details><summary>Detalhes técnicos</summary>{configError}</details>
            </Notice>
          )}
          {walletError && <Notice tone="danger">{walletError}</Notice>}
          {wallet && !onLocalNetwork && (
            <Notice title="Rede incorreta" tone="warning">Sua carteira está em outra rede. Troque para a rede do sistema (#{CHAIN_ID}) no seletor de redes da carteira.</Notice>
          )}
          {loadError && (
            <Notice action={<Button onClick={() => void loadContext()} size="sm">Tentar novamente</Button>} title="Não foi possível carregar seus dados" tone="danger">
              {loadError}
            </Notice>
          )}
          {visibleContext && pending > 0 && page !== "meter" && (
            <Notice
              action={<Button onClick={() => navigate("meter")} size="sm">Ver medidor</Button>}
              title={pending === 1 ? "1 transferência de medidor aguarda a sua resposta" : `${pending} transferências de medidor aguardam a sua resposta`}
              tone="info"
            >
              A distribuidora propôs passar um medidor para outra carteira. Sem a sua aceitação, a mudança só vale depois do prazo do aviso público.
            </Notice>
          )}
        </div>
        <div className="ui-tx-dock">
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
              <p className="ui-entry-note">Cada leitura é assinada pelo medidor e registrada para você conferir.</p>
            </section>
            <section className="ui-entry-main">
              <h1>Conecte a carteira associada ao seu medidor</h1>
              <p>Acompanhe seu consumo, veja suas cobranças e pague pelo portal. A carteira (por exemplo, a MetaMask) é o aplicativo que identifica você no sistema.</p>
              <Button icon={<Wallet aria-hidden size={16} />} onClick={() => void connectWallet()} variant="primary">Conectar carteira</Button>
            </section>
          </div>
        )}
        {wallet && onLocalNetwork && !visibleContext && !loadError && (
          <div className="loading-line"><Skeleton label="Carregando seus dados…" lines={5} /></div>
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
            {page === "meter" && (
              <MyMeters busy={paying} meters={visibleContext.meters} now={visibleContext.chainTimestamp} onAcceptTransfer={(meterId, newCustomer) => void acceptTransfer(meterId, newCustomer)} />
            )}
            {page === "records" && <Records loadRecords={loadRecords} meters={visibleContext.meters} />}
          </>
        )}
      </main>
      <BillStatement
        onClose={() => setStatementBill(null)}
        paymentTx={paymentTx?.billId === statementBill?.id ? paymentTx?.hash : null}
        statement={statement}
      />
      {config && <footer className="appfoot">Ambiente de demonstração · Registro <code title={config.registryAddress}>{formatAddress(config.registryAddress)}</code> (rede #{CHAIN_ID})</footer>}
    </div>
  );
}
