import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getAddress, isAddress, type Address, type Hash } from "viem";
import { ArrowLeftRight, ChartColumn, CircuitBoard, Fingerprint, Gauge, LayoutDashboard, Menu, ReceiptText, RefreshCw, X } from "lucide-react";
import { Button, EmptyState, LumenMark, Notice, ThemeToggle, TxStatus, formatAddress, isTransactionInFlight, usePathRoute, type TransactionState } from "@tcc/ui";
import { accessKey, ownerCheck, resolveAccess, type AccessCheck } from "./blockchain/access";
import { createRegistryPublicClient } from "./blockchain/clients";
import { resolveBlockchainConfig, type BlockchainConfig } from "./blockchain/config";
import { TransactionRevertedError, classifyFailure } from "./blockchain/errors";
import {
  findReceipt,
  loadMeterHistory,
  loadRegistrySnapshot,
  readMeterState,
  submitRegistryWrite,
  verifyAdminAccess,
  type RegistrySnapshot,
  type RegistryWrite,
  type WritePhase,
  type WriteResult
} from "./blockchain/registry";
import {
  applyAccountsChanged,
  connectWalletWithAccountPicker,
  detectAuthorizedWallet,
  type ConnectedWallet
} from "./blockchain/wallet";
import { AccessGate } from "./components/AccessGate";
import { SubmittedTransactions, type SubmittedTransaction } from "./components/SubmittedTransactions";
import { Bills } from "./pages/Bills";
import { Consumption } from "./pages/Consumption";
import { Dashboard } from "./pages/Dashboard";
import { Devices } from "./pages/Devices";
import { Firmware, type TxLabels } from "./pages/Firmware";
import { Meters } from "./pages/Meters";

type Page = "dashboard" | "meters" | "bills" | "consumption" | "devices" | "firmware";

const CHAIN_ID = 31337;
const paths: Record<Page, string> = {
  dashboard: "/",
  meters: "/medidores",
  bills: "/cobrancas",
  consumption: "/consumo",
  devices: "/dispositivos",
  firmware: "/firmware"
};
const navigation = [
  { id: "dashboard", label: "Visão geral", icon: LayoutDashboard },
  { id: "meters", label: "Medidores", icon: Gauge },
  { id: "bills", label: "Cobranças", icon: ReceiptText },
  { id: "consumption", label: "Consumo", icon: ChartColumn },
  { id: "devices", label: "Dispositivos", icon: Fingerprint },
  { id: "firmware", label: "Firmware", icon: CircuitBoard }
] as const satisfies ReadonlyArray<{ id: Page; label: string; icon: unknown }>;

const writeLabels: Record<RegistryWrite["functionName"], string> = {
  registerMeter: "Cadastro de medidor",
  activateMeter: "Ativação de medidor",
  deactivateMeter: "Desativação de medidor",
  setMeterCustomer: "Associação de cliente",
  proposeMeterCustomer: "Proposta de troca de cliente",
  applyMeterCustomerChange: "Troca de cliente",
  cancelMeterCustomerChange: "Cancelamento de troca de cliente",
  setMeterFirmware: "Firmware do medidor",
  setMeterReportInterval: "Intervalo de envio",
  proposeMeterFirmware: "Proposta de firmware",
  proposeMeterReportInterval: "Proposta de intervalo de envio",
  registerFirmware: "Registro de versão de firmware",
  authorizeFirmware: "Liberação de versão de firmware",
  revokeFirmware: "Suspensão de versão de firmware",
  enforceMeterFirmware: "Atualização de segurança",
  cancelMeterProposals: "Cancelamento de propostas",
  setTariff: "Tarifa",
  createBill: "Cobrança",
  cancelBill: "Cancelamento de cobrança",
  clearTamper: "Regularização de violação"
};

const INTERRUPTED = "Operação interrompida pela troca de conta ou de rede; nada foi enviado. Se a carteira ainda exibir a solicitação, recuse-a.";

export interface AdminActions {
  // Envia uma escrita administrativa já validada; lança erro (classificável) em qualquer falha.
  submit: (action: RegistryWrite, onPhase: (phase: WritePhase) => void) => Promise<WriteResult>;
  findReceipt: (hash: Hash) => Promise<WriteResult["receipt"] | null>;
  readMeterState: (meterId: bigint) => Promise<{ firmwareVersion: bigint; customer: Address | null }>;
  refresh: () => Promise<RegistrySnapshot | null>;
  setOperationRunning: (running: boolean) => void;
}

const sameWallet = (a: ConnectedWallet | null, b: ConnectedWallet | null) => accessKey(a) === accessKey(b);

export default function App() {
  const { page, navigate, link } = usePathRoute(paths);
  const [menuOpen, setMenuOpen] = useState(false);
  const [config, setConfig] = useState<BlockchainConfig | null>(null);
  const [configError, setConfigError] = useState("");
  const [publicClient, setPublicClient] = useState<ReturnType<typeof createRegistryPublicClient> | null>(null);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState("");
  const [check, setCheck] = useState<AccessCheck | null>(null);
  const [checkAttempt, setCheckAttempt] = useState(0);
  // Dados sempre amarrados à conta + rede que os carregou: nunca exibidos para outra.
  const [loaded, setLoaded] = useState<{ key: string; data: RegistrySnapshot } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [transaction, setTransaction] = useState<TransactionState>({ phase: "idle" });
  const [transactionLabels, setTransactionLabels] = useState<TxLabels | undefined>(undefined);
  const [operationRunning, setOperationRunning] = useState(false);
  const [submitted, setSubmitted] = useState<Array<SubmittedTransaction & { generation: number }>>([]);

  // `generation` muda (de forma síncrona, no próprio evento) a cada troca de conta/rede: respostas
  // assíncronas iniciadas antes são descartadas. `operation` identifica a escrita dona do `transaction`.
  const generation = useRef(0);
  const loadSequence = useRef(0);
  const operation = useRef(0);
  const walletRef = useRef<ConnectedWallet | null>(null);
  walletRef.current = wallet;

  const key = accessKey(wallet);
  const access = resolveAccess({
    configError,
    hasProvider: typeof window !== "undefined" && Boolean(window.ethereum),
    connecting,
    wallet,
    expectedChainId: CHAIN_ID,
    check
  });
  const authorized = access.kind === "authorized";
  const authorizedRef = useRef(false);
  authorizedRef.current = authorized;
  const snapshot = authorized && loaded && loaded.key === key ? loaded.data : null;

  const invalidate = useCallback(() => {
    generation.current += 1;
    loadSequence.current += 1;
    operation.current += 1;
    setCheck(null);
    setLoaded(null);
    setLoadError("");
    setLoading(false);
    // Só o que ainda não foi enviado é interrompido; transação com hash continua acompanhada até o receipt.
    setTransaction((current) => current.phase === "preparing" || current.phase === "awaiting-wallet"
      ? { phase: "error", message: INTERRUPTED }
      : current);
  }, []);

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

  useEffect(() => {
    const provider = window.ethereum;
    if (!provider) return;

    const handleChainChanged = (chainId: string) => {
      const current = walletRef.current;
      if (!current || current.chainId === Number(chainId)) return;
      invalidate();
      setWallet({ ...current, chainId: Number(chainId) });
    };
    const handleAccountsChanged = (accounts: string[]) => {
      try {
        setWalletError("");
        const next = applyAccountsChanged(walletRef.current, accounts);
        if (sameWallet(next, walletRef.current)) return;
        invalidate();
        setWallet(next);
      } catch (error) {
        setWalletError(classifyFailure(error).message);
      }
    };

    void detectAuthorizedWallet(provider)
      .then((detected) => {
        if (walletRef.current || !detected) return;
        invalidate();
        setWallet(detected);
      })
      .catch(() => undefined);

    provider.on("chainChanged", handleChainChanged);
    provider.on("accountsChanged", handleAccountsChanged);
    return () => {
      provider.removeListener("chainChanged", handleChainChanged);
      provider.removeListener("accountsChanged", handleAccountsChanged);
    };
  }, [invalidate]);

  // Verificação de acesso: rede do RPC, contrato no endereço configurado e owner() == conta conectada.
  useEffect(() => {
    if (!config || !publicClient || !wallet || wallet.chainId !== CHAIN_ID) return;
    const checkedKey = accessKey(wallet)!;
    const started = generation.current;
    setCheck({ key: checkedKey, status: "checking" });
    verifyAdminAccess(publicClient, config)
      .then((owner) => {
        if (started === generation.current) setCheck(ownerCheck(checkedKey, owner, wallet));
      })
      .catch((error) => {
        if (started === generation.current) setCheck({ key: checkedKey, status: "error", message: classifyFailure(error).message });
      });
  }, [config, publicClient, wallet, checkAttempt]);

  // Lê sempre a conta atual (refs): um `refresh` guardado por um componente antigo nunca carrega para outra conta.
  const refresh = useCallback(async (): Promise<RegistrySnapshot | null> => {
    const current = walletRef.current;
    const currentKey = accessKey(current);
    if (!config || !publicClient || !current || !currentKey || !authorizedRef.current) return null;
    const started = generation.current;
    const sequence = ++loadSequence.current;
    const isCurrent = () => started === generation.current && sequence === loadSequence.current;
    setLoading(true);
    setLoadError("");
    try {
      const data = await loadRegistrySnapshot(publicClient, config);
      if (!isCurrent()) return null;
      if (data.owner.toLowerCase() !== current.address.toLowerCase()) {
        setLoaded(null);
        setCheck({ key: currentKey, status: "unauthorized" });
        return null;
      }
      setLoaded({ key: currentKey, data });
      return data;
    } catch (error) {
      if (isCurrent()) setLoadError(classifyFailure(error).message);
      return null;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [config, publicClient]);

  useEffect(() => {
    if (authorized) void refresh();
  }, [authorized, key, refresh]);

  // Bloqueia qualquer nova escrita enquanto uma transação (simples, wizard ou lote) está em andamento.
  const busy = isTransactionInFlight(transaction) || operationRunning;

  async function connectWallet() {
    const provider = window.ethereum;
    if (!provider) {
      setWalletError("Nenhuma carteira digital encontrada no navegador. Instale ou habilite uma extensão de carteira.");
      return;
    }
    setConnecting(true);
    setWalletError("");
    try {
      const next = await connectWalletWithAccountPicker(provider);
      if (!sameWallet(next, walletRef.current)) {
        invalidate();
        setWallet(next);
      }
    } catch (error) {
      setWalletError(classifyFailure(error).message);
    } finally {
      setConnecting(false);
    }
  }

  const settle = useCallback((hash: Hash, status: SubmittedTransaction["status"]) => {
    setSubmitted((list) => list.flatMap((tx) => {
      if (tx.hash !== hash) return [tx];
      // Enviada e concluída na mesma sessão: a própria tela que a enviou mostra o resultado.
      if (tx.generation === generation.current) return [];
      return [{ ...tx, status }];
    }));
  }, []);

  const submit = useCallback(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> => {
    const current = walletRef.current;
    if (!config || !publicClient) throw new Error("Dados do sistema não carregados. Atualize e tente novamente.");
    if (!current) throw new Error("Conecte sua carteira para continuar.");
    if (current.chainId !== CHAIN_ID) throw new Error("Conecte sua carteira à rede do sistema.");
    if (!authorizedRef.current) throw new Error("A carteira conectada não tem permissão de administrador.");
    const provider = window.ethereum;
    if (!provider) throw new Error("A carteira digital foi desconectada do navegador.");
    const sentIn = generation.current;
    let hash: Hash | undefined;
    try {
      const result = await submitRegistryWrite(publicClient, config, current.address, provider, action, (phase) => {
        if (phase.phase === "submitted") {
          const sent = phase.hash;
          hash = sent;
          setSubmitted((list) => [...list, { hash: sent, label: writeLabels[action.functionName], account: current.address, status: "pending", generation: sentIn }]);
        }
        onPhase(phase);
      });
      settle(result.hash, "confirmed");
      return result;
    } catch (error) {
      if (hash) settle(hash, error instanceof TransactionRevertedError ? "reverted" : "unknown");
      throw error;
    }
  }, [config, publicClient, settle]);

  const actions: AdminActions = useMemo(() => ({
    submit,
    refresh,
    setOperationRunning,
    findReceipt: async (hash) => publicClient ? findReceipt(publicClient, hash) : null,
    readMeterState: async (meterId) => {
      if (!publicClient || !config) throw new Error("Dados do sistema não carregados.");
      return readMeterState(publicClient, config, meterId);
    }
  }), [submit, refresh, publicClient, config]);

  async function runAdminWrite(action: RegistryWrite, labels?: TxLabels) {
    if (busy) return;
    const own = ++operation.current;
    let sentHash: Hash | undefined;
    // Escrita substituída (troca de conta) só volta a atualizar o aviso se já tinha hash exibido.
    const apply = (next: TransactionState) => setTransaction((current) =>
      own === operation.current || (sentHash !== undefined && "hash" in current && current.hash === sentHash) ? next : current);
    setTransactionLabels(labels);
    try {
      const { hash } = await submit(action, (phase) => {
        if (phase.phase === "submitted" || phase.phase === "confirming") sentHash = phase.hash;
        apply(phase);
      });
      apply({ phase: "confirmed", hash });
      void refresh();
    } catch (error) {
      const failure = classifyFailure(error);
      apply(failure.kind === "reverted" && failure.hash
        ? { phase: "reverted", hash: failure.hash, message: failure.message }
        : { phase: "error", message: failure.message, ...(failure.hash ? { hash: failure.hash } : {}) });
    }
  }

  const loadHistory = useCallback(async (meterId: bigint) => {
    if (!publicClient || !config) throw new Error("Dados do sistema não carregados.");
    return loadMeterHistory(publicClient, config, meterId);
  }, [publicClient, config]);

  function associateCustomer(meterId: bigint, customerText: string) {
    if (!isAddress(customerText.trim())) {
      setTransaction({ phase: "error", message: "Informe um endereço Ethereum válido para o cliente." });
      return;
    }
    const customer = getAddress(customerText.trim());
    const current = snapshot?.meters.find((view) => view.meter.id === meterId)?.customer ?? null;
    // Medidor com cliente: a troca passa pelo aviso público do contrato (setMeterCustomer reverteria).
    const functionName = current && current !== customer ? "proposeMeterCustomer" : "setMeterCustomer";
    void runAdminWrite({ functionName, args: [meterId, customer] });
  }

  const shownHash = "hash" in transaction ? transaction.hash : undefined;
  // Transações enviadas por uma conta/rede anterior: acompanhadas aqui, já que a tela que as enviou foi fechada.
  const earlier = submitted.filter((tx) => tx.generation !== generation.current && tx.hash !== shownHash);
  const sharedNotices = (
    <>
      {walletError && <Notice tone="danger">{walletError}</Notice>}
      <TxStatus
        labels={transactionLabels}
        onDismiss={() => {
          setTransaction({ phase: "idle" });
          if (shownHash) setSubmitted((list) => list.filter((tx) => tx.hash !== shownHash));
        }}
        state={transaction}
      />
      <SubmittedTransactions onDismiss={(hash) => setSubmitted((list) => list.filter((tx) => tx.hash !== hash))} transactions={earlier} />
    </>
  );

  if (access.kind !== "authorized") {
    return (
      <AccessGate
        access={access}
        expectedChainId={CHAIN_ID}
        notices={walletError || transaction.phase !== "idle" || earlier.length ? sharedNotices : undefined}
        onConnect={() => void connectWallet()}
        onRetry={() => setCheckAttempt((attempt) => attempt + 1)}
      />
    );
  }

  const meters = snapshot?.meters ?? [];
  const bills = snapshot?.bills ?? [];
  const writesDisabled = loading || busy || !snapshot;
  const initialLoading = loading && !snapshot;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sidebar-head">
          <div className="brand">
            <LumenMark size={30} variant="distributor" />
            <div><strong>Lumen</strong><span>Distribuidora</span></div>
          </div>
          <ThemeToggle className="sidebar-theme" />
          <button
            aria-controls="main-navigation"
            aria-expanded={menuOpen}
            className="menu-toggle"
            onClick={() => setMenuOpen((open) => !open)}
            type="button"
          >
            {menuOpen ? <X aria-hidden size={18} /> : <Menu aria-hidden size={18} />}
            <span>Menu</span>
          </button>
        </div>
        <div className={`sidebar-body${menuOpen ? " sidebar-open" : ""}`}>
          <nav aria-label="Navegação principal" id="main-navigation" onClick={() => setMenuOpen(false)}>
            {navigation.map(({ id, label, icon: Icon }) => (
              <a {...link(id)} aria-current={page === id ? "page" : undefined} className="nav-item" key={id}>
                <Icon aria-hidden size={18} strokeWidth={1.75} />
                <span>{label}</span>
              </a>
            ))}
          </nav>
          <div className="sidebar-foot">
            <div className="account">
              <span className="account-label">Administrador</span>
              <code title={access.address}>{formatAddress(access.address)}</code>
              <span className="account-meta">Rede #{CHAIN_ID}{config ? <> · registro <code title={config.registryAddress}>{formatAddress(config.registryAddress)}</code></> : null}</span>
            </div>
            <div className="account-actions">
              <Button
                disabled={loading}
                icon={<RefreshCw aria-hidden className={loading ? "ui-spin" : undefined} size={15} />}
                onClick={() => void refresh()}
                size="sm"
                variant="ghost"
              >
                {loading ? "Atualizando…" : "Atualizar dados"}
              </Button>
              <Button icon={<ArrowLeftRight aria-hidden size={15} />} onClick={() => void connectWallet()} size="sm" variant="ghost">Trocar conta</Button>
            </div>
          </div>
        </div>
      </aside>

      <main className="content">
        <div className="notices">
          {loadError && (
            <Notice
              action={<Button onClick={() => void refresh()} size="sm">Tentar novamente</Button>}
              title="Não foi possível carregar os dados"
              tone="danger"
            >
              {loadError}
            </Notice>
          )}
          {sharedNotices}
        </div>

        {page === null && (
          <EmptyState action={<a className="ui-link-button" {...link("dashboard")}>Ir para a visão geral</a>} title="Página não encontrada">
            O endereço acessado não corresponde a nenhuma tela do portal.
          </EmptyState>
        )}
        {page === "dashboard" && <Dashboard bills={bills} loading={initialLoading} meters={meters} snapshot={snapshot} onNavigate={navigate} />}
        {page === "meters" && (
          <Meters
            actions={actions}
            disabled={writesDisabled}
            loading={initialLoading}
            meters={meters}
            onAssociate={associateCustomer}
            onCustomerChange={(meterId, action) => void runAdminWrite({ functionName: action === "apply" ? "applyMeterCustomerChange" : "cancelMeterCustomerChange", args: [meterId] })}
            onOpenFirmware={() => navigate("firmware")}
            onSetActive={(meterId, active) => void runAdminWrite({ functionName: active ? "activateMeter" : "deactivateMeter", args: [meterId] })}
            onClearTamper={(meterId, reason) => void runAdminWrite({ functionName: "clearTamper", args: [meterId, reason] })}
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
            onCancelBill={(billId, reason) => void runAdminWrite({ functionName: "cancelBill", args: [billId, reason] })}
            onSetTariff={(wei) => void runAdminWrite({ functionName: "setTariff", args: [wei] })}
            snapshot={snapshot}
            tariffWeiPerWh={snapshot?.tariffWeiPerWh ?? 0n}
          />
        )}
        {page === "consumption" && <Consumption meters={meters} />}
        {page === "devices" && <Devices meters={meters} />}
        {page === "firmware" && (
          <Firmware
            disabled={writesDisabled}
            loading={initialLoading}
            meters={meters}
            loadHistory={loadHistory}
            onWrite={(action, labels) => void runAdminWrite(action, labels)}
            snapshot={snapshot}
          />
        )}
      </main>
    </div>
  );
}
