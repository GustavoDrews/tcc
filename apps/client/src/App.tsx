import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRegistryPublicClient } from "./blockchain/clients";
import { resolveBlockchainConfig, type BlockchainConfig } from "./blockchain/config";
import { sameAddress } from "./blockchain/customer";
import {
  assertRegistryDeployed,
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
import { TransactionFeedback, type TransactionState } from "./components/TransactionFeedback";
import { Bills } from "./pages/Bills";
import { Consumption } from "./pages/Consumption";
import { Dashboard } from "./pages/Dashboard";
import { MyMeters } from "./pages/MyMeters";
import type { Bill } from "@tcc/types/src/index";
import type { Hash } from "viem";

type Page = "dashboard" | "meter" | "consumption" | "bills";

const CHAIN_ID = 31337;
const navigation: Array<{ id: Page; label: string; icon: string }> = [
  { id: "dashboard", label: "Dashboard", icon: "⌂" },
  { id: "meter", label: "Meu Medidor", icon: "◉" },
  { id: "consumption", label: "Consumo", icon: "↗" },
  { id: "bills", label: "Cobranças", icon: "▤" }
];

function messageFromError(error: unknown): string {
  if (error && typeof error === "object" && "shortMessage" in error && typeof error.shortMessage === "string") {
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

export default function App() {
  const [page, setPage] = useState<Page>("dashboard");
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
      setWalletError("Carteira injetada não encontrada. Instale ou habilite MetaMask no navegador.");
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
    if (!config || !publicClient || !payer || !provider) {
      setTransaction({ phase: "error", message: "Não foi possível realizar o pagamento. Conecte sua carteira." });
      return;
    }
    if (payer.chainId !== CHAIN_ID) {
      setTransaction({ phase: "error", message: "Conecte sua carteira à rede Anvil local (31337)." });
      return;
    }

    // Só atualiza o feedback se a conta que iniciou o pagamento ainda for a conta ativa.
    const stillPayer = () => sameAddress(walletRef.current?.address, payer.address);
    setTransaction({ phase: "awaiting-wallet" });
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
        }
      );
      if (stillPayer()) setTransaction({ phase: "confirmed", hash: result.hash });
    } catch (error) {
      if (stillPayer()) {
        setTransaction({
          phase: "error",
          message: `Não foi possível realizar o pagamento. ${messageFromError(error)}`,
          ...(submittedHash ? { hash: submittedHash } : {})
        });
      }
    } finally {
      void loadContext();
    }
  }

  const paying = transaction.phase === "awaiting-wallet"
    || transaction.phase === "submitted"
    || transaction.phase === "confirming";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">T</div>
          <div><strong>Energia</strong><span>Cliente · TCC</span></div>
        </div>
        <nav aria-label="Navegação principal">
          {navigation.map((item) => (
            <button
              aria-current={page === item.id ? "page" : undefined}
              className={`nav-item ${page === item.id ? "nav-active" : ""}`}
              key={item.id}
              onClick={() => setPage(item.id)}
            >
              <span className="nav-icon">{item.icon}</span>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className="network-dot" />
          <div><strong>Anvil local</strong><small>Chain ID {CHAIN_ID}</small></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="network-label"><span className="network-dot" /> Anvil local · Chain ID {CHAIN_ID}</div>
          <div className="wallet-area">
            {wallet ? (
              <div className="wallet-chip">
                <span className={`status-dot ${onLocalNetwork ? "dot-good" : "dot-alert"}`} />
                <span className="wallet-address">{wallet.address}</span>
                <span className="wallet-role">Minha conta</span>
              </div>
            ) : (
              <button className="button button-primary" onClick={() => void connectWallet()}>
                Conectar carteira
              </button>
            )}
            {wallet && (
              <button className="button button-quiet button-small" onClick={() => void connectWallet()}>
                Reconectar
              </button>
            )}
          </div>
        </header>

        <div className="content-area">
          {!wallet && (
            <div className="notice notice-info">Conecte sua carteira à rede Anvil local.</div>
          )}
          {wallet && !onLocalNetwork && (
            <div className="notice notice-warning">
              Rede incorreta (Chain ID {wallet.chainId}). Conecte sua carteira à rede Anvil local ({CHAIN_ID}).
            </div>
          )}
          {configError && <div className="notice notice-error">{configError}</div>}
          {walletError && <div className="notice notice-error">{walletError}</div>}
          {loadError && (
            <div className="notice notice-error">
              <span>{loadError}</span>
              <button className="button button-small button-quiet" onClick={() => void loadContext()}>Tentar novamente</button>
            </div>
          )}
          {config && (
            <div className="connection-meta">
              <span>EnergyRegistry</span><code>{config.registryAddress}</code>
            </div>
          )}
          <TransactionFeedback state={transaction} />

          {wallet && onLocalNetwork && !visibleContext && !loadError && (
            <p className="muted">Consultando a blockchain…</p>
          )}
          {wallet && onLocalNetwork && visibleContext && (
            <>
              {page === "dashboard" && (
                <Dashboard account={wallet.address} context={visibleContext} loading={loading} onRefresh={() => void loadContext()} />
              )}
              {page === "meter" && <MyMeters meters={visibleContext.meters} />}
              {page === "consumption" && <Consumption meters={visibleContext.meters} />}
              {page === "bills" && (
                <Bills
                  bills={visibleContext.bills}
                  wallet={wallet}
                  chainId={CHAIN_ID}
                  paying={paying}
                  onPay={(bill) => void payBill(bill)}
                />
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
