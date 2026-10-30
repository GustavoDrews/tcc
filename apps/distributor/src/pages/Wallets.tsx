import { useState, type FormEvent } from "react";
import { Wallet } from "lucide-react";
import { Badge, Button, CopyButton, DataTable, EmptyState, Field, KeyValueList, Notice, PageHeader, Section, formatAddress, type Column, Skeleton } from "@tcc/ui";
import { formatDateTime } from "../auth/format";
import { useSession } from "../auth/session";
import { useApiData } from "../auth/useApiData";
import { classifyFailure } from "../blockchain/errors";
import type { RegistryWrite } from "../blockchain/registry";
import { recordGovernanceTransaction } from "../operations/governance";

export type OperatorWrite = Extract<RegistryWrite, { functionName: "authorizeOperator" | "revokeOperator" }>;

interface WalletRow {
  id: string;
  address: string;
  label: string;
  createdAt: string;
  // Lidos do contrato a cada consulta: o cadastro no portal não autoriza nada.
  authorized: boolean;
  isRelayer: boolean;
}

interface ChainStatus {
  chainId: number;
  registryAddress: string;
  owner: string;
  paused: boolean;
  relayer: { address: string | null; authorized: boolean; isOwner: boolean };
}

interface WalletsProps {
  disabled: boolean;
  // Assina com a carteira do owner (fluxo de governança); `true` quando a transação foi confirmada.
  onGovernance: (action: OperatorWrite) => Promise<boolean>;
}

export function Wallets({ disabled, onGovernance }: WalletsProps) {
  const { api } = useSession();
  const wallets = useApiData<WalletRow[]>("/v1/wallets");
  const status = useApiData<ChainStatus>("/v1/chain/status");
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [hash, setHash] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  // Autorizar uma carteira que não é o relayer dá acesso direto ao contrato: pede confirmação explícita.
  const [confirming, setConfirming] = useState<{ wallet: WalletRow; action: OperatorWrite["functionName"] } | null>(null);
  const rows = wallets.data ?? [];
  const relayer = status.data?.relayer;

  const reloadAll = () => { wallets.reload(); status.reload(); };

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await api.post("/v1/wallets", { address: address.trim(), label });
      setAddress("");
      setLabel("");
      wallets.reload();
    } catch (failure) {
      setError(classifyFailure(failure).message);
    } finally {
      setSaving(false);
    }
  }

  async function recordHash(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await recordGovernanceTransaction(api, hash.trim() as `0x${string}`);
      setHash("");
      setMessage("Transação registrada no portal.");
      reloadAll();
    } catch (failure) {
      setError(classifyFailure(failure).message);
    } finally {
      setSaving(false);
    }
  }

  async function sign(wallet: WalletRow, action: OperatorWrite["functionName"]) {
    setConfirming(null);
    setError("");
    setMessage("");
    const confirmed = await onGovernance({ functionName: action, args: [wallet.address as `0x${string}`] });
    if (confirmed) reloadAll();
  }

  const columns: Array<Column<WalletRow>> = [
    { key: "label", header: "Rótulo", render: (wallet) => <strong>{wallet.label}</strong>, sortValue: (wallet) => wallet.label },
    { key: "address", header: "Endereço", render: (wallet) => <><code title={wallet.address}>{formatAddress(wallet.address)}</code> <CopyButton label="Copiar endereço" value={wallet.address} /></> },
    { key: "role", header: "Papel", render: (wallet) => wallet.isRelayer ? <Badge tone="brand">Conta operacional da API</Badge> : <span className="ui-muted">Outra carteira</span> },
    { key: "authorized", header: "No registro", info: "Autorizada: a carteira pode enviar operações ao registro. Só o titular autoriza ou revoga, assinando na carteira dele.", render: (wallet) => <Badge tone={wallet.authorized ? "success" : "neutral"}>{wallet.authorized ? "Autorizada" : "Não autorizada"}</Badge>, sortValue: (wallet) => (wallet.authorized ? 1 : 0) },
    { key: "since", header: "Cadastrada em", priority: "low", render: (wallet) => formatDateTime(wallet.createdAt), sortValue: (wallet) => wallet.createdAt },
    { key: "actions", header: "", render: (wallet) => (
      <Button
        aria-label={`${wallet.authorized ? "Revogar" : "Autorizar"} ${wallet.label}`}
        disabled={disabled}
        onClick={() => setConfirming({ wallet, action: wallet.authorized ? "revokeOperator" : "authorizeOperator" })}
        size="sm"
        variant={wallet.authorized ? "ghost" : "secondary"}
      >
        {wallet.authorized ? "Revogar" : "Autorizar"}
      </Button>
    ) }
  ];

  return (
    <>
      <PageHeader
        description="Quem pode operar o registro além do titular. A autorização vale no registro e só a carteira do titular a assina, no navegador: o portal nunca guarda essa chave."
        title="Carteiras"
      />
      {error && <Notice tone="danger">{error}</Notice>}
      {message && <Notice tone="success">{message}</Notice>}

      <Section info="Carteira própria da API, usada para enviar ao registro as operações pedidas no portal. É separada da carteira do titular, cuja chave nunca fica na API." title="Conta operacional da API">
        {status.error && <Notice tone="danger">{status.error}</Notice>}
        {status.data && (
          <>
            <KeyValueList
              items={[
                { label: "Conta operacional", value: relayer?.address ?? "Não configurada", mono: Boolean(relayer?.address) },
                { label: "Autorizada no registro", value: relayer?.authorized ? "Sim" : "Não" },
                { label: "Titular do registro", value: status.data.owner, mono: true, info: "Dono do registro. Só esta carteira autoriza operadores e altera a tarifa." },
                { label: "Registro pausado", value: status.data.paused ? "Sim" : "Não", info: "Pausado, o registro recusa novas leituras e ativações de medidores." }
              ]}
            />
            {!relayer?.address && <Notice tone="danger">A API não tem conta operacional configurada: nenhuma operação do dia a dia será executada.</Notice>}
            {relayer?.address && !relayer.authorized && (
              <Notice tone="warning" title="A conta operacional não está autorizada">
                As operações pedidas ao portal vão falhar com “não autorizada” até que o titular autorize o endereço acima. Cadastre-o abaixo e use “Autorizar”.
              </Notice>
            )}
          </>
        )}
      </Section>

      <Section flush title="Carteiras de operador">
        <DataTable
          caption="Carteiras de operador"
          columns={columns}
          empty={wallets.loading ? <Skeleton label="Carregando carteiras…" lines={3} /> : <EmptyState icon={<Wallet size={20} />} title="Nenhuma carteira cadastrada" />}
          initialSort={{ key: "label", direction: "asc" }}
          rowKey={(wallet) => wallet.id}
          rows={rows}
        />
        {wallets.error && <Notice tone="danger">{wallets.error}</Notice>}
      </Section>

      {confirming && (
        <Notice
          action={
            <div className="row-actions">
              <Button onClick={() => setConfirming(null)} size="sm" variant="ghost">Cancelar</Button>
              <Button disabled={disabled} onClick={() => void sign(confirming.wallet, confirming.action)} size="sm" variant="danger">
                Continuar e assinar na carteira
              </Button>
            </div>
          }
          title={confirming.action === "authorizeOperator" ? `Autorizar ${confirming.wallet.label}?` : `Revogar ${confirming.wallet.label}?`}
          tone="warning"
        >
          {confirming.action === "revokeOperator"
            ? (confirming.wallet.isRelayer
              ? "Esta é a conta operacional da API: sem ela autorizada, nenhuma operação do portal será executada até nova autorização."
              : "A carteira deixa de poder operar o registro na próxima transação.")
            : (confirming.wallet.isRelayer
              ? "A transação será assinada pela carteira do titular, que o navegador vai pedir para conectar."
              : "Esta carteira poderá operar o registro direto, fora das permissões do portal e sem a trilha de auditoria. Autorize apenas a conta operacional da API (e uma reserva para rotação).")}
        </Notice>
      )}

      <Section description="Cadastrar só identifica a carteira nesta lista; não a autoriza." title="Cadastrar carteira">
        <form className="inline-form" onSubmit={(event) => void register(event)}>
          <Field id="wallet-address" info="Endereço público da carteira: 0x seguido de 40 caracteres. Para a conta operacional, use o endereço mostrado acima." label="Endereço" required>
            <input autoComplete="off" onChange={(event) => setAddress(event.target.value)} placeholder="0x…" value={address} />
          </Field>
          <Field id="wallet-label" label="Rótulo" required>
            <input autoComplete="off" maxLength={120} onChange={(event) => setLabel(event.target.value)} placeholder="Ex.: API principal" value={label} />
          </Field>
          <Button disabled={saving || !address.trim() || !label.trim()} type="submit">Cadastrar</Button>
        </form>
      </Section>

      <Section
        description="Use quando uma assinatura do titular foi confirmada na rede, mas não aparece no portal."
        title="Registrar transação do titular"
      >
        <form className="inline-form" onSubmit={(event) => void recordHash(event)}>
          <Field id="governance-hash" info="Hash da transação: 0x seguido de 64 caracteres. Aparece na atividade da carteira do titular (ex.: MetaMask). O portal confere na rede antes de registrar." label="Código da transação" required>
            <input autoComplete="off" onChange={(event) => setHash(event.target.value)} placeholder="0x…" value={hash} />
          </Field>
          <Button disabled={saving || !/^0x[0-9a-fA-F]{64}$/.test(hash.trim())} type="submit">Registrar</Button>
        </form>
      </Section>
    </>
  );
}
