import { useCallback, useEffect, useMemo, useState } from "react";
import { getAddress, isAddress, stringToHex, type Address, type Hash } from "viem";
import { createRegistryPublicClient, createRegistryWalletClient } from "./blockchain/clients";
import { resolveBlockchainConfig, type BlockchainConfig } from "./blockchain/config";
import {
  loadRegistrySnapshot,
  submitRegistryWrite,
  type RegistrySnapshot,
  type RegistryWrite
} from "./blockchain/registry";
import { TransactionFeedback, type TransactionState } from "./components/TransactionFeedback";
import { Bills } from "./pages/Bills";
import { Consumption } from "./pages/Consumption";
import { Dashboard } from "./pages/Dashboard";
import { Devices } from "./pages/Devices";
import { Meters } from "./pages/Meters";

type Page = "dashboard" | "meters" | "consumption" | "bills" | "devices";
interface ConnectedWallet {
  address: Address;
  chainId: number;
}

const navigation: Array<{ id: Page; label: string; icon: string }> = [
  { id: "dashboard", label: "Dashboard", icon: "⌂" },
  { id: "meters", label: "Medidores", icon: "◉" },
  { id: "consumption", label: "Consumo", icon: "↗" },
  { id: "bills", label: "Cobranças", icon: "▤" },
  { id: "devices", label: "Dispositivos", icon: "⌘" }
];

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

  const refresh = useCallback(async () => {
    if (!config || !publicClient) return;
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
      setSnapshot(await loadRegistrySnapshot(publicClient, config));
    } catch (error) {
      setLoadError(messageFromError(error));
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
      if (!accounts[0]) {
        setWallet(null);
        return;
      }
      try {
        const address = getAddress(accounts[0]);
        setWallet((current) => current ? { ...current, address } : current);
      } catch (error) {
        setWalletError(messageFromError(error));
      }
    };

    provider.on("chainChanged", handleChainChanged);
    provider.on("accountsChanged", handleAccountsChanged);
    return () => {
      provider.removeListener("chainChanged", handleChainChanged);
      provider.removeListener("accountsChanged", handleAccountsChanged);
    };
  }, []);

  const isAdmin = useMemo(
    () => Boolean(
      wallet
      && snapshot
      && wallet.chainId === 31337
      && wallet.address.toLowerCase() === snapshot.owner.toLowerCase()
    ),
    [wallet, snapshot]
  );
  const walletOnLocalNetwork = wallet?.chainId === 31337;

  async function connectWallet() {
    const provider = window.ethereum;
    if (!provider) {
      setWalletError("Carteira injetada não encontrada. Instale ou habilite MetaMask no navegador.");
      return;
    }
    try {
      setWalletError("");
      const client = createRegistryWalletClient(undefined, provider);
      const addresses = await client.requestAddresses();
      if (!addresses[0]) throw new Error("A carteira não retornou uma conta autorizada.");
      const chainId = await client.getChainId();
      setWallet({ address: getAddress(addresses[0]), chainId });
    } catch (error) {
      setWalletError(messageFromError(error));
    }
  }

  async function runAdminWrite(action: RegistryWrite) {
    if (!config || !publicClient || !snapshot) {
      setTransaction({ phase: "error", message: "Contrato não carregado. Verifique o Anvil e a configuração." });
      return;
    }
    if (!wallet) {
      setTransaction({ phase: "error", message: "Conecte sua carteira à rede Anvil local." });
      return;
    }
    if (wallet.chainId !== 31337) {
      setTransaction({ phase: "error", message: "Conecte sua carteira à rede Anvil local (Chain ID 31337)." });
      return;
    }
    if (wallet.address.toLowerCase() !== snapshot.owner.toLowerCase()) {
      setTransaction({ phase: "error", message: "A carteira conectada não é a conta administrativa do contrato." });
      return;
    }
    const provider = window.ethereum;
    if (!provider) {
      setTransaction({ phase: "error", message: "A carteira injetada foi desconectada do navegador." });
      return;
    }

    setTransaction({ phase: "awaiting-wallet" });
    let submittedHash: Hash | undefined;
    try {
      const hash = await submitRegistryWrite(
        publicClient,
        config,
        wallet.address,
        provider,
        action,
        (submitted) => {
          submittedHash = submitted;
          setTransaction({ phase: "submitted", hash: submitted });
        },
        () => {
          if (submittedHash) setTransaction({ phase: "confirming", hash: submittedHash });
        }
      );
      setTransaction({ phase: "confirmed", hash });
      void refresh();
    } catch (error) {
      setTransaction({
        phase: "error",
        message: messageFromError(error),
        ...(submittedHash ? { hash: submittedHash } : {})
      });
    }
  }

  function registerMeter(deviceId: string, deviceIdentity: string) {
    try {
      const deviceIdBytes = stringToHex(deviceId, { size: 32 });
      const identityBytes = stringToHex(deviceIdentity, { size: 32 });
      void runAdminWrite({ functionName: "registerMeter", args: [deviceIdBytes, identityBytes] });
    } catch (error) {
      setTransaction({ phase: "error", message: messageFromError(error) });
    }
  }

  function associateCustomer(meterId: bigint, customerText: string) {
    if (!isAddress(customerText.trim())) {
      setTransaction({ phase: "error", message: "Informe um endereço Ethereum válido para o cliente." });
      return;
    }
    void runAdminWrite({
      functionName: "setMeterCustomer",
      args: [meterId, getAddress(customerText.trim())]
    });
  }

  function setMeterActive(meterId: bigint, active: boolean) {
    void runAdminWrite({
      functionName: active ? "activateMeter" : "deactivateMeter",
      args: [meterId]
    });
  }

  function setTariff(weiPerWhText: string) {
    try {
      void runAdminWrite({ functionName: "setTariff", args: [BigInt(weiPerWhText)] });
    } catch (error) {
      setTransaction({ phase: "error", message: messageFromError(error) });
    }
  }

  function createBill(meterId: bigint, startIndex: bigint, endIndex: bigint, dueDate: bigint) {
    void runAdminWrite({
      functionName: "createBill",
      args: [meterId, startIndex, endIndex, dueDate]
    });
  }

  const meters = snapshot?.meters ?? [];
  const bills = snapshot?.bills ?? [];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">T</div>
          <div><strong>Energia</strong><span>Distribuidora · TCC</span></div>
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
          <div><strong>Anvil local</strong><small>Chain ID 31337</small></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="network-label"><span className="network-dot" /> Ethereum local</div>
          <div className="wallet-area">
            {wallet ? (
              <div className="wallet-chip">
                <span className={`status-dot ${walletOnLocalNetwork ? "dot-good" : "dot-alert"}`} />
                <span className="wallet-address">{wallet.address}</span>
                <span className="wallet-role">{isAdmin ? "Admin" : "Carteira"}</span>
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
          {wallet && !walletOnLocalNetwork && (
            <div className="notice notice-warning">
              Rede incorreta (Chain ID {wallet.chainId}). Conecte sua carteira à rede Anvil local (31337).
            </div>
          )}
          {wallet && walletOnLocalNetwork && snapshot && !isAdmin && (
            <div className="notice notice-warning">
              Carteira conectada não é a conta administrativa. Owner do contrato: {snapshot.owner}
            </div>
          )}
          {configError && <div className="notice notice-error">{configError}</div>}
          {walletError && <div className="notice notice-error">{walletError}</div>}
          {loadError && (
            <div className="notice notice-error">
              <span>{loadError}</span>
              <button className="button button-small button-quiet" onClick={() => void refresh()}>Tentar novamente</button>
            </div>
          )}
          {snapshot && (
            <div className="connection-meta">
              <span>EnergyRegistry</span><code>{config?.registryAddress}</code>
              <span>Owner</span><code>{snapshot.owner}</code>
            </div>
          )}
          <TransactionFeedback state={transaction} />

          {page === "dashboard" && (
            <Dashboard meters={meters} bills={bills} loading={loading} onRefresh={() => void refresh()} />
          )}
          {page === "meters" && (
            <Meters
              meters={meters}
              disabled={!isAdmin || loading}
              onRegister={registerMeter}
              onAssociate={associateCustomer}
              onSetActive={setMeterActive}
            />
          )}
          {page === "consumption" && <Consumption meters={meters} />}
          {page === "bills" && (
            <Bills
              meters={meters}
              bills={bills}
              tariffWeiPerWh={snapshot?.tariffWeiPerWh ?? 0n}
              disabled={!isAdmin || loading}
              onSetTariff={setTariff}
              onCreateBill={createBill}
            />
          )}
          {page === "devices" && <Devices meters={meters} />}
        </div>
      </main>
    </div>
  );
}
