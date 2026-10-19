import { useCallback, useEffect, useMemo, useState } from "react";
import { getAddress, isAddress, type Address, type Hash } from "viem";
import { Activity, Cpu, Gauge, LayoutDashboard, Receipt, RefreshCw, Wallet } from "lucide-react";
import { Button, Notice, TxStatus, formatAddress, isTransactionInFlight, type TransactionState } from "@tcc/ui";
import { createRegistryPublicClient } from "./blockchain/clients";
import { resolveBlockchainConfig, type BlockchainConfig } from "./blockchain/config";
import { classifyFailure } from "./blockchain/errors";
import {
  findReceipt,
  loadRegistrySnapshot,
  readMeterState,
  submitRegistryWrite,
  type RegistrySnapshot,
  type RegistryWrite,
  type WritePhase,
  type WriteResult
} from "./blockchain/registry";
import {
  applyAccountsChanged,
  connectWalletWithAccountPicker,
  detectAuthorizedWallet,
  isOwnerWallet,
  type ConnectedWallet
} from "./blockchain/wallet";
import { Bills } from "./pages/Bills";
import { Consumption } from "./pages/Consumption";
import { Dashboard } from "./pages/Dashboard";
import { Devices } from "./pages/Devices";
import { Meters } from "./pages/Meters";

type Page = "dashboard" | "meters" | "bills" | "consumption" | "devices";

const CHAIN_ID = 31337;
const navigation = [
  { id: "dashboard", label: "Visão geral", icon: LayoutDashboard },
  { id: "meters", label: "Medidores", icon: Gauge },
  { id: "bills", label: "Cobranças", icon: Receipt },
  { id: "consumption", label: "Consumo", icon: Activity },
  { id: "devices", label: "Dispositivos", icon: Cpu }
] as const satisfies ReadonlyArray<{ id: Page; label: string; icon: unknown }>;

export interface AdminActions {
  // Envia uma escrita administrativa já validada; lança erro (classificável) em qualquer falha.
  submit: (action: RegistryWrite, onPhase: (phase: WritePhase) => void) => Promise<WriteResult>;
  findReceipt: (hash: Hash) => Promise<WriteResult["receipt"] | null>;
  readMeterState: (meterId: bigint) => Promise<{ firmwareVersion: bigint; customer: Address | null }>;
  refresh: () => Promise<RegistrySnapshot | null>;
  setOperationRunning: (running: boolean) => void;
}

export default function App() {
  const [page, setPage] = useState<Page>("dashboard");
  const [config, setConfig] = useState<BlockchainConfig | null>(null);
  const [configError, setConfigError] = useState("");
  const [publicClient, setPublicClient] = useState<ReturnType<typeof createRegistryPublicClient> | null>(null);
  const [snapshot, setSnapshot] = useState<RegistrySnapshot | null>(null);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [walletError, setWalletError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [transaction, setTransaction] = useState<TransactionState>({ phase: "idle" });
  const [operationRunning, setOperationRunning] = useState(false);

  useEffect(() => {
    try {
      const resolved = resolveBlockchainConfig(
        import.meta.env.VITE_ANVIL_RPC_URL,
        import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS
      );
      setConfig(resolved);
      setPublicClient(createRegistryPublicClient(resolved));
    } catch (error) {
      setConfigError(classifyFailure(error).message);
    }
  }, []);

  const refresh = useCallback(async (): Promise<RegistrySnapshot | null> => {
    if (!config || !publicClient) return null;
    setLoading(true);
    setLoadError("");
    try {
      const chainId = await publicClient.getChainId();
      if (chainId !== config.chainId) {
        throw new Error(`O RPC informado está na rede ${chainId}; esperado Chain ID ${config.chainId} (Anvil).`);
      }
      const bytecode = await publicClient.getBytecode({ address: config.registryAddress });
      if (!bytecode) {
        throw new Error("EnergyRegistry não encontrado no endereço configurado. Faça o deploy e atualize o .env.");
      }
      const loaded = await loadRegistrySnapshot(publicClient, config);
      setSnapshot(loaded);
      return loaded;
    } catch (error) {
      setLoadError(classifyFailure(error).message);
      return null;
    } finally {
      setLoading(false);
    }
  }, [config, publicClient]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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
        setWalletError(classifyFailure(error).message);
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

  const isAdmin = useMemo(() => isOwnerWallet(wallet, snapshot?.owner, CHAIN_ID), [wallet, snapshot]);
  const walletOnLocalNetwork = wallet?.chainId === CHAIN_ID;
  // Bloqueia qualquer nova escrita enquanto uma transação (simples, wizard ou lote) está em andamento.
  const busy = isTransactionInFlight(transaction) || operationRunning;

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
      setWalletError(classifyFailure(error).message);
    }
  }

  const submit = useCallback(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> => {
    if (!config || !publicClient || !snapshot) throw new Error("Contrato não carregado. Verifique o Anvil e a configuração.");
    if (!wallet) throw new Error("Conecte sua carteira à rede Anvil local.");
    if (wallet.chainId !== CHAIN_ID) throw new Error("Conecte sua carteira à rede Anvil local (Chain ID 31337).");
    if (wallet.address.toLowerCase() !== snapshot.owner.toLowerCase()) {
      throw new Error("A carteira conectada não é a conta administrativa do contrato.");
    }
    const provider = window.ethereum;
    if (!provider) throw new Error("A carteira injetada foi desconectada do navegador.");
    return submitRegistryWrite(publicClient, config, wallet.address, provider, action, onPhase);
  }, [config, publicClient, snapshot, wallet]);

  const actions: AdminActions = useMemo(() => ({
    submit,
    refresh,
    setOperationRunning,
    findReceipt: async (hash) => publicClient ? findReceipt(publicClient, hash) : null,
    readMeterState: async (meterId) => {
      if (!publicClient || !config) throw new Error("Contrato não carregado.");
      return readMeterState(publicClient, config, meterId);
    }
  }), [submit, refresh, publicClient, config]);

  async function runAdminWrite(action: RegistryWrite) {
    if (busy) return;
    try {
      const { hash } = await submit(action, (phase) => setTransaction(phase));
      setTransaction({ phase: "confirmed", hash });
      void refresh();
    } catch (error) {
      const failure = classifyFailure(error);
      setTransaction(failure.kind === "reverted" && failure.hash
        ? { phase: "reverted", hash: failure.hash, message: failure.message }
        : { phase: "error", message: failure.message, ...(failure.hash ? { hash: failure.hash } : {}) });
    }
  }

  function associateCustomer(meterId: bigint, customerText: string) {
    if (!isAddress(customerText.trim())) {
      setTransaction({ phase: "error", message: "Informe um endereço Ethereum válido para o cliente." });
      return;
    }
    void runAdminWrite({ functionName: "setMeterCustomer", args: [meterId, getAddress(customerText.trim())] });
  }

  const meters = snapshot?.meters ?? [];
  const bills = snapshot?.bills ?? [];
  const writesDisabled = !isAdmin || loading || busy;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden><Gauge size={18} /></span>
          <div><strong>EnergyRegistry</strong><span>Distribuidora</span></div>
        </div>
        <nav aria-label="Navegação principal">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              aria-current={page === id ? "page" : undefined}
              className="nav-item"
              key={id}
              onClick={() => setPage(id)}
              type="button"
            >
              <Icon aria-hidden size={17} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className={`network-dot ${snapshot ? "network-ok" : "network-off"}`} aria-hidden />
          <div>
            <strong>Anvil · Chain ID {CHAIN_ID}</strong>
            {config && <code title={config.registryAddress}>{formatAddress(config.registryAddress)}</code>}
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <Button
            disabled={loading}
            icon={<RefreshCw aria-hidden className={loading ? "ui-spin" : undefined} size={15} />}
            onClick={() => void refresh()}
            size="sm"
            variant="ghost"
          >
            {loading ? "Atualizando…" : "Atualizar dados"}
          </Button>
          <div className="wallet-area">
            {wallet ? (
              <>
                <div className="wallet-chip" title={wallet.address}>
                  <span className={`network-dot ${walletOnLocalNetwork ? "network-ok" : "network-bad"}`} aria-hidden />
                  <code>{formatAddress(wallet.address)}</code>
                  <span className={`wallet-role ${isAdmin ? "wallet-admin" : ""}`}>{isAdmin ? "Owner" : "Sem permissão"}</span>
                </div>
                <Button onClick={() => void connectWallet()} size="sm" variant="ghost">Trocar conta</Button>
              </>
            ) : (
              <Button icon={<Wallet aria-hidden size={16} />} onClick={() => void connectWallet()} variant="primary">
                Conectar carteira
              </Button>
            )}
          </div>
        </header>

        <main className="content">
          <div className="notices">
            {configError && <Notice title="Configuração inválida" tone="danger">{configError}</Notice>}
            {loadError && (
              <Notice
                action={<Button onClick={() => void refresh()} size="sm">Tentar novamente</Button>}
                title="Não foi possível ler o contrato"
                tone="danger"
              >
                {loadError}
              </Notice>
            )}
            {walletError && <Notice tone="danger">{walletError}</Notice>}
            {!wallet && <Notice tone="info">Conecte a carteira owner do contrato para executar ações administrativas. A leitura funciona sem carteira.</Notice>}
            {wallet && !walletOnLocalNetwork && (
              <Notice title="Rede incorreta" tone="warning">
                A carteira está na Chain ID {wallet.chainId}. Selecione a rede Anvil local (31337).
              </Notice>
            )}
            {wallet && walletOnLocalNetwork && snapshot && !isAdmin && (
              <Notice title="Carteira sem permissão administrativa" tone="warning">
                Somente o owner do contrato (<code>{snapshot.owner}</code>) pode registrar medidores e gerar cobranças. As regras são impostas pelo contrato.
              </Notice>
            )}
            <TxStatus onDismiss={() => setTransaction({ phase: "idle" })} state={transaction} />
          </div>

          {page === "dashboard" && <Dashboard bills={bills} loading={loading && !snapshot} meters={meters} snapshot={snapshot} onNavigate={setPage} />}
          {page === "meters" && (
            <Meters
              actions={actions}
              disabled={writesDisabled}
              loading={loading && !snapshot}
              meters={meters}
              onAssociate={associateCustomer}
              onSetActive={(meterId, active) => void runAdminWrite({ functionName: active ? "activateMeter" : "deactivateMeter", args: [meterId] })}
              snapshot={snapshot}
            />
          )}
          {page === "bills" && (
            <Bills
              actions={actions}
              bills={bills}
              disabled={writesDisabled}
              meters={meters}
              onCreateBill={(meterId, start, end, due) => void runAdminWrite({ functionName: "createBill", args: [meterId, start, end, due] })}
              onSetTariff={(wei) => void runAdminWrite({ functionName: "setTariff", args: [wei] })}
              snapshot={snapshot}
              tariffWeiPerWh={snapshot?.tariffWeiPerWh ?? 0n}
            />
          )}
          {page === "consumption" && <Consumption meters={meters} />}
          {page === "devices" && <Devices meters={meters} />}
        </main>
      </div>
    </div>
  );
}
