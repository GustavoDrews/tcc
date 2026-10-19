import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRegistryPublicClient } from "./blockchain/clients";
import { resolveBlockchainConfig, type BlockchainConfig } from "./blockchain/config";
import { sameAddress } from "./blockchain/customer";
import {
  assertRegistryDeployed,
  findBillPaymentTx,
  loadCustomerContext,
  submitBillPayment,
  type CustomerContext
} from "./blockchain/registry";
import {
  applyAccountsChanged,
  connectWalletWithAccountPicker,
  detectAuthorizedWallet,
  type ConnectedWallet
} from "./blockchain/wallet";
import { TransactionRevertedError } from "./blockchain/errors";
import { buildStatement } from "./bills/statement";
import { BillStatement } from "./components/BillStatement";
import { Bills } from "./pages/Bills";
import { Consumption } from "./pages/Consumption";
import { Home } from "./pages/Home";
import { MyMeters } from "./pages/MyMeters";
import type { Bill } from "@tcc/types/src/index";
import type { Hash } from "viem";
import { Activity, Gauge, House, Receipt, RefreshCw, Wallet, Zap } from "lucide-react";
import { Button, EmptyState, LumenMark, Notice, TxStatus, formatAddress, isTransactionInFlight, nowSeconds, type TransactionState } from "@tcc/ui";

type Page = "home" | "consumption" | "bills" | "meter";

const CHAIN_ID = 31337;
const navigation = [
  { id: "home", label: "Início", icon: House },
  { id: "consumption", label: "Consumo", icon: Activity },
  { id: "bills", label: "Cobranças", icon: Receipt },
  { id: "meter", label: "Medidor", icon: Gauge }
] as const satisfies ReadonlyArray<{ id: Page; label: string; icon: unknown }>;

function messageFromError(error: unknown): string {
  if (error && typeof error === "object" && "shortMessage" in error && typeof error.shortMessage === "string") {
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

export default function App() {
  const [page, setPage] = useState<Page>("home");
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
  const statement = statementBill && visibleContext && config
    ? buildStatement(statementBill, visibleContext.meters, { registryAddress: config.registryAddress, chainId: CHAIN_ID }, nowSeconds())
    : null;

  return (
    <div className="shell">
      <header className="appbar">
        <div className="appbar-inner">
          <div className="brand">
            <LumenMark size={30} variant="client" />
            <div><strong>Lumen</strong><span>Minha energia</span></div>
          </div>
          <nav aria-label="Navegação principal" className="topnav">
            {navigation.map(({ id, label, icon: Icon }) => (
              <button aria-current={page === id ? "page" : undefined} className="topnav-item" key={id} onClick={() => setPage(id)} type="button">
                <Icon aria-hidden size={16} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="wallet-area">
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
            ) : (
              <Button icon={<Wallet aria-hidden size={16} />} onClick={() => void connectWallet()} variant="primary">Conectar carteira</Button>
            )}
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
          <TxStatus
            labels={{ "awaiting-wallet": "Aguardando aprovação do pagamento na carteira…", confirmed: "Pagamento confirmado." }}
            onDismiss={() => setTransaction({ phase: "idle" })}
            state={transaction}
          />
        </div>

        {!wallet && (
          <section className="welcome">
            <EmptyState
              action={<Button icon={<Wallet aria-hidden size={16} />} onClick={() => void connectWallet()} variant="primary">Conectar carteira</Button>}
              icon={<Zap size={20} />}
              title="Conecte a carteira associada ao seu medidor"
            >
              Acompanhe seu consumo, consulte cobranças e faça pagamentos com segurança.
            </EmptyState>
          </section>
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
                onNavigate={setPage}
                onPay={(bill) => void payBill(bill)}
                onStatement={setStatementBill}
                paying={paying}
                wallet={wallet}
              />
            )}
            {page === "consumption" && <Consumption meters={visibleContext.meters} />}
            {page === "bills" && (
              <Bills
                bills={visibleContext.bills}
                chainId={CHAIN_ID}
                onPay={(bill) => void payBill(bill)}
                onStatement={setStatementBill}
                paying={paying}
                wallet={wallet}
              />
            )}
            {page === "meter" && <MyMeters meters={visibleContext.meters} />}
          </>
        )}
      </main>
      <BillStatement
        onClose={() => setStatementBill(null)}
        paymentTx={paymentTx?.billId === statementBill?.id ? paymentTx?.hash : null}
        statement={statement}
      />
      {config && <footer className="appfoot">Registro <code>{config.registryAddress}</code> · Rede #{CHAIN_ID}</footer>}
    </div>
  );
}
