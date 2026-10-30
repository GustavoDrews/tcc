import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getAddress, isAddress, type Address, type Hash } from "viem";
import { ChartColumn, Fingerprint, Gauge, History, LayoutDashboard, LogOut, Menu, ReceiptText, RefreshCw, ScrollText, Users as UsersIcon, Wallet, X } from "lucide-react";
import { Button, EmptyState, LumenMark, Notice, ThemeToggle, TxStatus, formatAddress, isTransactionInFlight, usePageChrome, usePathRoute, type TransactionState } from "@tcc/ui";
import { PERMISSIONS, roleLabels, type Permission } from "./auth/permissions";
import { SessionGate } from "./auth/SessionGate";
import { SessionProvider, useSession } from "./auth/session";
import { createRegistryPublicClient } from "./blockchain/clients";
import { resolveBlockchainConfig } from "./blockchain/config";
import { classifyFailure } from "./blockchain/errors";
import {
  findReceipt,
  loadRegistrySnapshot,
  readMeterState,
  verifyAdminAccess,
  type RegistrySnapshot,
  type RegistryWrite,
  type WritePhase,
  type WriteResult
} from "./blockchain/registry";
import { recordGovernanceTransaction, signAsOwner } from "./operations/governance";
import { isGovernanceWrite, relayWrite } from "./operations/relay";
import { Audit } from "./pages/Audit";
import { Bills } from "./pages/Bills";
import { Consumption } from "./pages/Consumption";
import { Dashboard } from "./pages/Dashboard";
import { Devices } from "./pages/Devices";
import { Meters } from "./pages/Meters";
import { Operations } from "./pages/Operations";
import { Users } from "./pages/Users";
import { Wallets } from "./pages/Wallets";

type Page = "dashboard" | "meters" | "bills" | "consumption" | "devices" | "operations" | "wallets" | "users" | "audit";

// Textos opcionais de uma escrita, por fase; sem eles o TxStatus usa os padrões.
type TxLabels = Partial<Record<Exclude<TransactionState["phase"], "idle" | "error" | "reverted">, string>>;

const CHAIN_ID = 31337;
const paths: Record<Page, string> = {
  dashboard: "/",
  meters: "/medidores",
  bills: "/cobrancas",
  consumption: "/consumo",
  devices: "/dispositivos",
  operations: "/operacoes",
  wallets: "/carteiras",
  users: "/usuarios",
  audit: "/auditoria"
};

// Quem enxerga cada tela. A lista de permissões vem do servidor; isto só organiza a interface (a API autoriza).
const pageAccess: Record<Page, readonly Permission[]> = {
  dashboard: [PERMISSIONS.reportsRead],
  meters: [PERMISSIONS.metersRead],
  bills: [PERMISSIONS.billsRead],
  consumption: [PERMISSIONS.reportsRead],
  devices: [PERMISSIONS.reportsRead],
  operations: [PERMISSIONS.operationsReadAll, PERMISSIONS.operationsReadOwn],
  wallets: [PERMISSIONS.walletsManage],
  users: [PERMISSIONS.usersManage],
  audit: [PERMISSIONS.auditRead]
};

const navigation = [
  { id: "dashboard", label: "Visão geral", icon: LayoutDashboard },
  { id: "meters", label: "Medidores", icon: Gauge },
  { id: "bills", label: "Cobranças", icon: ReceiptText },
  { id: "consumption", label: "Consumo", icon: ChartColumn },
  { id: "devices", label: "Dispositivos", icon: Fingerprint },
  { id: "operations", label: "Operações", icon: History },
  { id: "wallets", label: "Carteiras", icon: Wallet },
  { id: "users", label: "Usuários", icon: UsersIcon },
  { id: "audit", label: "Auditoria", icon: ScrollText }
] as const satisfies ReadonlyArray<{ id: Page; label: string; icon: unknown }>;

const pageTitles: Record<Page, string> = {
  dashboard: "Visão geral",
  meters: "Medidores",
  bills: "Cobranças",
  consumption: "Consumo",
  devices: "Dispositivos",
  operations: "Operações",
  wallets: "Carteiras",
  users: "Usuários",
  audit: "Auditoria"
};

export interface AdminActions {
  // Envia uma escrita administrativa já validada; lança erro (classificável) em qualquer falha.
  submit: (action: RegistryWrite, onPhase: (phase: WritePhase) => void) => Promise<WriteResult>;
  findReceipt: (hash: Hash) => Promise<WriteResult["receipt"] | null>;
  readMeterState: (meterId: bigint) => Promise<{ customer: Address | null }>;
  refresh: () => Promise<RegistrySnapshot | null>;
  setOperationRunning: (running: boolean) => void;
}

export default function App() {
  return (
    <SessionProvider>
      <SessionGate>
        <Portal />
      </SessionGate>
    </SessionProvider>
  );
}

function Portal() {
  const { state, api, can, canAny, logout } = useSession();
  const { page, navigate, link } = usePathRoute(paths);
  const [menuOpen, setMenuOpen] = useState(false);
  // Os dados do contrato são públicos: o portal os lê direto do RPC, sem carteira e sem passar pela API.
  const setup = useMemo(() => {
    try {
      const config = resolveBlockchainConfig(
        import.meta.env.VITE_ANVIL_RPC_URL,
        import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS
      );
      return { config, publicClient: createRegistryPublicClient(config), error: "" };
    } catch (error) {
      return { config: null, publicClient: null, error: classifyFailure(error).message };
    }
  }, []);
  const { config, publicClient } = setup;
  const [snapshot, setSnapshot] = useState<RegistrySnapshot | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [transaction, setTransaction] = useState<TransactionState>({ phase: "idle" });
  const [transactionLabels, setTransactionLabels] = useState<TxLabels | undefined>(undefined);
  const [operationRunning, setOperationRunning] = useState(false);
  // Transações do owner já minerada(s) cujo registro no portal falhou: o hash fica aqui até ser registrado.
  const [unrecorded, setUnrecorded] = useState<Hash[]>([]);
  const [recordError, setRecordError] = useState("");

  const loadSequence = useRef(0);
  const verified = useRef(false);
  // Chaves de idempotência das escritas pela API: repetir o mesmo pedido após uma falha de rede não envia outra transação.
  const idempotencyKeys = useRef(new Map<string, string>());
  const operation = useRef(0);

  // Uma resposta antiga nunca sobrescreve uma carga mais nova; o portal desmontado (sessão encerrada) ignora o resto.
  const refresh = useCallback(async (): Promise<RegistrySnapshot | null> => {
    if (!config || !publicClient) return null;
    const sequence = ++loadSequence.current;
    setLoading(true);
    setLoadError("");
    try {
      if (!verified.current) {
        await verifyAdminAccess(publicClient, config);
        verified.current = true;
      }
      const data = await loadRegistrySnapshot(publicClient, config);
      if (sequence !== loadSequence.current) return null;
      setSnapshot(data);
      return data;
    } catch (error) {
      if (sequence === loadSequence.current) setLoadError(classifyFailure(error).message);
      return null;
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [config, publicClient]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Gaveta do menu (telas estreitas): Esc fecha.
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  // Bloqueia qualquer nova escrita enquanto uma transação (simples, wizard ou lote) está em andamento.
  const busy = isTransactionInFlight(transaction) || operationRunning;

  const submit = useCallback(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> => {
    if (!config || !publicClient) throw new Error("Dados do sistema não carregados. Atualize e tente novamente.");
    // Tarifa e lista de operadores só valem assinadas pelo owner, na carteira dele; o resto é executado pela API.
    if (isGovernanceWrite(action)) {
      return signAsOwner(
        { api, publicClient, config, onUnrecorded: (hash) => setUnrecorded((list) => (list.includes(hash) ? list : [...list, hash])) },
        action,
        onPhase
      );
    }
    return relayWrite({ api, publicClient, keys: idempotencyKeys.current }, action, onPhase);
  }, [api, config, publicClient]);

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

  // `true` quando a transação foi confirmada (as páginas que dependem do resultado recarregam a própria lista).
  async function runAdminWrite(action: RegistryWrite, labels?: TxLabels): Promise<boolean> {
    if (busy) return false;
    const own = ++operation.current;
    let sentHash: Hash | undefined;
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
      return true;
    } catch (error) {
      const failure = classifyFailure(error);
      apply(failure.kind === "reverted" && failure.hash
        ? { phase: "reverted", hash: failure.hash, message: failure.message }
        : { phase: "error", message: failure.message, ...(failure.hash ? { hash: failure.hash } : {}) });
      return false;
    }
  }

  function associateCustomer(meterId: bigint, customerText: string) {
    if (!isAddress(customerText.trim())) {
      setTransaction({ phase: "error", message: "Informe uma carteira válida para o cliente: começa com 0x e tem 42 caracteres." });
      return;
    }
    const customer = getAddress(customerText.trim());
    const current = snapshot?.meters.find((view) => view.meter.id === meterId)?.customer ?? null;
    // Medidor com cliente: a troca passa pelo aviso público do contrato (setMeterCustomer reverteria).
    const functionName = current && current !== customer ? "proposeMeterCustomer" : "setMeterCustomer";
    void runAdminWrite({ functionName, args: [meterId, customer] });
  }

  async function recordPending(hash: Hash) {
    setRecordError("");
    try {
      await recordGovernanceTransaction(api, hash);
      setUnrecorded((list) => list.filter((item) => item !== hash));
    } catch (error) {
      setRecordError(classifyFailure(error).message);
    }
  }

  const allowed = (id: Page) => canAny(...pageAccess[id]);
  const visibleNavigation = navigation.filter(({ id }) => allowed(id));
  // Perfil sem acesso à visão geral (funcionário) abre na primeira tela que pode usar.
  const home = visibleNavigation[0]?.id ?? null;
  const shown: Page | null = page === "dashboard" && !allowed("dashboard") ? home : page;
  usePageChrome(shown, `${shown ? pageTitles[shown] : "Página não encontrada"} · Lumen Distribuidora`);

  const meters = snapshot?.meters ?? [];
  const bills = snapshot?.bills ?? [];
  const writesDisabled = loading || busy || !snapshot;
  const initialLoading = loading && !snapshot;
  const user = state.status === "authenticated" ? state.user : null;

  return (
    <div className="shell">
      {menuOpen && <div aria-hidden className="sidebar-scrim" onClick={() => setMenuOpen(false)} />}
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
            {visibleNavigation.map(({ id, label, icon: Icon }) => (
              <a {...link(id)} aria-current={shown === id ? "page" : undefined} className="nav-item" key={id}>
                <Icon aria-hidden size={18} strokeWidth={1.75} />
                <span>{label}</span>
              </a>
            ))}
          </nav>
          <div className="sidebar-foot">
            <div className="account">
              <span className="account-label">{user ? roleLabels[user.role] : ""}</span>
              {user && <code title={user.displayName}>{user.username}</code>}
              {user?.role === "admin" && (
                <details className="account-meta">
                  <summary>Detalhes técnicos</summary>
                  Rede #{CHAIN_ID}{config ? <> · registro <code title={config.registryAddress}>{formatAddress(config.registryAddress)}</code></> : null}
                </details>
              )}
            </div>
            <div className="account-actions">
              <Button
                disabled={loading || !config}
                icon={<RefreshCw aria-hidden className={loading ? "ui-spin" : undefined} size={15} />}
                onClick={() => { setMenuOpen(false); void refresh(); }}
                size="sm"
                variant="ghost"
              >
                {loading ? "Atualizando…" : "Atualizar dados"}
              </Button>
              <Button icon={<LogOut aria-hidden size={15} />} onClick={() => { setMenuOpen(false); void logout(); }} size="sm" variant="ghost">Sair</Button>
            </div>
          </div>
        </div>
      </aside>

      <main className="content">
        <div className="notices">
          {setup.error && (
            <Notice title="Configuração incompleta" tone="danger">
              O portal não conseguiu se conectar ao registro. Avise o administrador do sistema.
              <details><summary>Detalhes técnicos</summary>{setup.error}</details>
            </Notice>
          )}
          {loadError && (
            <Notice
              action={<Button onClick={() => void refresh()} size="sm">Tentar novamente</Button>}
              title="Não foi possível carregar os dados"
              tone="danger"
            >
              {loadError}
            </Notice>
          )}
          {unrecorded.map((hash) => (
            <Notice
              action={<Button onClick={() => void recordPending(hash)} size="sm">Registrar agora</Button>}
              key={hash}
              title="Transação confirmada, mas ainda não registrada no portal"
              tone="warning"
            >
              A transação <code title={hash}>{formatAddress(hash)}</code> foi assinada pelo titular do registro e aceita pela rede, mas o
              portal não conseguiu guardá-la na auditoria. A mudança já está valendo no registro.
            </Notice>
          ))}
          {recordError && <Notice tone="danger">{recordError}</Notice>}
        </div>
        <div className="ui-tx-dock">
          <TxStatus
            labels={transactionLabels}
            onDismiss={() => setTransaction({ phase: "idle" })}
            state={transaction}
          />
        </div>

        {shown === null && page === null && (
          <EmptyState action={home ? <a className="ui-link-button" {...link(home)}>Ir para o início</a> : undefined} title="Página não encontrada">
            O endereço acessado não corresponde a nenhuma tela do portal.
          </EmptyState>
        )}
        {shown === null && page !== null && (
          <EmptyState title="Sem acesso">Seu perfil não inclui nenhuma tela do portal. Peça a um administrador para revisar o seu acesso.</EmptyState>
        )}
        {shown !== null && !allowed(shown) && (
          <EmptyState action={home ? <a className="ui-link-button" {...link(home)}>Ir para o início</a> : undefined} title="Sem permissão para esta tela">
            O seu perfil não inclui acesso a esta página. Peça a um administrador se precisar dela.
          </EmptyState>
        )}
        {shown === "dashboard" && allowed("dashboard") && <Dashboard bills={bills} loading={initialLoading} meters={meters} snapshot={snapshot} onNavigate={navigate} />}
        {shown === "meters" && allowed("meters") && (
          <Meters
            actions={actions}
            can={can}
            disabled={writesDisabled}
            loading={initialLoading}
            meters={meters}
            onAssociate={associateCustomer}
            onCustomerChange={(meterId, action) => void runAdminWrite({ functionName: action === "apply" ? "applyMeterCustomerChange" : "cancelMeterCustomerChange", args: [meterId] })}
            onSetFirmwareVersion={(meterId, version) => void runAdminWrite({ functionName: "setMeterFirmwareVersion", args: [meterId, version] })}
            onSetActive={(meterId, active) => void runAdminWrite({ functionName: active ? "activateMeter" : "deactivateMeter", args: [meterId] })}
            onClearTamper={(meterId, reason) => void runAdminWrite({ functionName: "clearTamper", args: [meterId, reason] })}
            snapshot={snapshot}
          />
        )}
        {shown === "bills" && allowed("bills") && (
          <Bills
            actions={actions}
            bills={bills}
            can={can}
            disabled={writesDisabled}
            meters={meters}
            onCreateBill={(meterId, start, end, due) => void runAdminWrite({ functionName: "createBill", args: [meterId, start, end, due] })}
            onCancelBill={(billId, reason) => void runAdminWrite({ functionName: "cancelBill", args: [billId, reason] })}
            onSetTariff={(wei) => void runAdminWrite({ functionName: "setTariff", args: [wei] })}
            snapshot={snapshot}
            tariffWeiPerWh={snapshot?.tariffWeiPerWh ?? 0n}
          />
        )}
        {shown === "consumption" && allowed("consumption") && <Consumption meters={meters} />}
        {shown === "devices" && allowed("devices") && <Devices meters={meters} />}
        {shown === "operations" && allowed("operations") && <Operations />}
        {shown === "wallets" && allowed("wallets") && (
          <Wallets disabled={writesDisabled} onGovernance={(action) => runAdminWrite(action)} />
        )}
        {shown === "users" && allowed("users") && <Users />}
        {shown === "audit" && allowed("audit") && <Audit />}
      </main>
    </div>
  );
}
