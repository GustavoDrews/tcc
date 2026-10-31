import { useState, type FormEvent } from "react";
import { Plus, Users as UsersIcon } from "lucide-react";
import { Badge, Button, CopyButton, DataTable, Dialog, EmptyState, Field, KeyValueList, Notice, PageHeader, Section, type Column, Skeleton } from "@tcc/ui";
import { formatDateTime } from "../auth/format";
import { roleLabels, type Role } from "../auth/permissions";
import { useSession } from "../auth/session";
import { useApiData } from "../auth/useApiData";
import { classifyFailure } from "../blockchain/errors";

interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

interface AdminSession {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  idleExpiresAt: string;
  ip: string | null;
  userAgent: string | null;
}

const roles: Role[] = ["employee", "manager", "admin"];

function stateBadge(user: AdminUser) {
  if (!user.isActive) return <Badge tone="neutral">Inativo</Badge>;
  if (user.mustChangePassword) return <Badge tone="warning">Troca de senha pendente</Badge>;
  return <Badge tone="success">Ativo</Badge>;
}

export function Users() {
  const { state } = useSession();
  const self = state.status === "authenticated" ? state.user.id : "";
  const { data, error, loading, reload } = useApiData<AdminUser[]>("/v1/users", { limit: 500 });
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  // A senha provisória só existe na resposta que a criou: fica na tela até o administrador fechar o aviso.
  const [secret, setSecret] = useState<{ username: string; password: string } | null>(null);
  const users = data ?? [];
  const detail = users.find((user) => user.id === detailId) ?? null;

  const columns: Array<Column<AdminUser>> = [
    { key: "name", header: "Nome", render: (user) => <strong>{user.displayName}</strong>, sortValue: (user) => user.displayName },
    { key: "username", header: "Usuário", render: (user) => <code>{user.username}</code>, sortValue: (user) => user.username },
    { key: "role", header: "Perfil", render: (user) => roleLabels[user.role], sortValue: (user) => user.role },
    { key: "state", header: "Estado", render: stateBadge, sortValue: (user) => (user.isActive ? 1 : 0) },
    { key: "last", header: "Último acesso", priority: "low", render: (user) => formatDateTime(user.lastLoginAt), sortValue: (user) => user.lastLoginAt },
    { key: "actions", header: "", render: (user) => <Button onClick={() => setDetailId(user.id)} size="sm" variant="ghost">Gerenciar</Button> }
  ];

  return (
    <>
      <PageHeader
        actions={<Button icon={<Plus aria-hidden size={16} />} onClick={() => setCreateOpen(true)} variant="primary">Novo usuário</Button>}
        description="Quem acessa o portal e com qual perfil. A senha provisória é mostrada uma única vez, na criação ou na redefinição."
        title="Usuários"
      />
      {secret && (
        <Notice
          action={<Button onClick={() => setSecret(null)} size="sm" variant="ghost">Fechar</Button>}
          title={`Senha provisória de ${secret.username}`}
          tone="warning"
        >
          <p>
            <code>{secret.password}</code> <CopyButton label="Copiar senha" value={secret.password} />
          </p>
          <p>Entregue por um canal seguro. Ela não será mostrada de novo e precisa ser trocada no primeiro acesso.</p>
        </Notice>
      )}
      {error && <Notice title="Não foi possível carregar os usuários" tone="danger">{error}</Notice>}
      <Section flush>
        <DataTable
          caption="Usuários do portal"
          columns={columns}
          empty={loading ? <Skeleton label="Carregando usuários…" lines={4} /> : <EmptyState icon={<UsersIcon size={20} />} title="Nenhum usuário" />}
          initialSort={{ key: "name", direction: "asc" }}
          onRowClick={(user) => setDetailId(user.id)}
          rowKey={(user) => user.id}
          rows={users}
          search={{ placeholder: "Buscar por nome ou usuário", text: (user) => `${user.displayName} ${user.username}` }}
        />
      </Section>
      <CreateUserDialog
        onClose={() => setCreateOpen(false)}
        onCreated={(username, password) => { setCreateOpen(false); setSecret({ username, password }); reload(); }}
        open={createOpen}
      />
      {detail && (
        <UserDetail
          onChanged={reload}
          onClose={() => setDetailId(null)}
          onSecret={(password) => { setDetailId(null); setSecret({ username: detail.username, password }); }}
          self={detail.id === self}
          user={detail}
        />
      )}
    </>
  );
}

function CreateUserDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (username: string, password: string) => void }) {
  const { api } = useSession();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<Role>("employee");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const created = await api.post<{ user: AdminUser; temporaryPassword: string }>("/v1/users", { username, displayName, role });
      setUsername("");
      setDisplayName("");
      setRole("employee");
      onCreated(created.user.username, created.temporaryPassword);
    } catch (failure) {
      setError(classifyFailure(failure).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      description="O servidor gera uma senha provisória; o usuário é obrigado a trocá-la no primeiro acesso."
      footer={
        <>
          <Button onClick={onClose} variant="ghost">Voltar</Button>
          <Button disabled={saving || !username.trim() || !displayName.trim()} form="create-user" type="submit" variant="primary">Criar usuário</Button>
        </>
      }
      onClose={onClose}
      open={open}
      title="Novo usuário"
    >
      <form className="stack" id="create-user" onSubmit={(event) => void submit(event)}>
        {error && <Notice tone="danger">{error}</Notice>}
        <Field hint="3 a 64 caracteres: letras minúsculas, dígitos, “.”, “_” ou “-”." id="new-username" label="Usuário" required>
          <input autoComplete="off" onChange={(event) => setUsername(event.target.value)} placeholder="ex.: maria.souza" value={username} />
        </Field>
        <Field id="new-display-name" label="Nome" required>
          <input autoComplete="off" maxLength={120} onChange={(event) => setDisplayName(event.target.value)} value={displayName} />
        </Field>
        <Field id="new-role" info="Administrador: tudo, inclusive usuários, carteiras, tarifa e auditoria. Gerente: relatórios e correções (cancelar cobrança, ativar/desativar, regularizar violação, trocar cliente). Funcionário: cadastrar medidor, associar o primeiro cliente e gerar cobranças." label="Perfil" required>
          <select onChange={(event) => setRole(event.target.value as Role)} value={role}>
            {roles.map((value) => <option key={value} value={value}>{roleLabels[value]}</option>)}
          </select>
        </Field>
      </form>
    </Dialog>
  );
}

function UserDetail({ user, self, onClose, onChanged, onSecret }: {
  user: AdminUser;
  self: boolean;
  onClose: () => void;
  onChanged: () => void;
  onSecret: (password: string) => void;
}) {
  const { api } = useSession();
  const sessions = useApiData<AdminSession[]>(`/v1/users/${user.id}/sessions`);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [role, setRole] = useState<Role>(user.role);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"" | "deactivate" | "reset">("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(classifyFailure(failure).message);
    } finally {
      setBusy(false);
      setConfirm("");
    }
  }

  const changed = displayName.trim() !== user.displayName || role !== user.role;
  const save = () => run(async () => {
    await api.patch(`/v1/users/${user.id}`, {
      ...(displayName.trim() !== user.displayName ? { displayName: displayName.trim() } : {}),
      ...(role !== user.role ? { role } : {})
    });
    onChanged();
    sessions.reload();
  });
  const toggleActive = () => run(async () => {
    await api.post(`/v1/users/${user.id}/${user.isActive ? "deactivate" : "reactivate"}`);
    onChanged();
    sessions.reload();
  });
  const resetPassword = () => run(async () => {
    const reset = await api.post<{ temporaryPassword: string }>(`/v1/users/${user.id}/reset-password`);
    onChanged();
    onSecret(reset.temporaryPassword);
  });
  const revokeAll = () => run(async () => {
    await api.delete(`/v1/users/${user.id}/sessions`);
    sessions.reload();
  });
  const revokeOne = (id: string) => run(async () => {
    await api.delete(`/v1/sessions/${id}`);
    sessions.reload();
  });

  return (
    <Dialog description={stateBadge(user)} onClose={onClose} open size="lg" title={`${user.displayName} · ${user.username}`}>
      {error && <Notice tone="danger">{error}</Notice>}
      {self && <Notice tone="info">Esta é a sua conta: você não pode alterar o seu próprio perfil nem se desativar. Peça a outro administrador.</Notice>}
      <KeyValueList
        items={[
          { label: "Perfil", value: roleLabels[user.role] },
          { label: "Último acesso", value: formatDateTime(user.lastLoginAt) },
          { label: "Criado em", value: formatDateTime(user.createdAt) }
        ]}
      />
      <form
        className="inline-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void save(); }}
      >
        <Field id={`display-name-${user.id}`} label="Nome">
          <input maxLength={120} onChange={(event) => setDisplayName(event.target.value)} value={displayName} />
        </Field>
        <Field hint="Mudar o perfil encerra as sessões abertas do usuário." id={`role-${user.id}`} info="Administrador: tudo, inclusive usuários, carteiras, tarifa e auditoria. Gerente: relatórios e correções (cancelar cobrança, ativar/desativar, regularizar violação, trocar cliente). Funcionário: cadastrar medidor, associar o primeiro cliente e gerar cobranças." label="Perfil">
          <select disabled={self} onChange={(event) => setRole(event.target.value as Role)} value={role}>
            {roles.map((value) => <option key={value} value={value}>{roleLabels[value]}</option>)}
          </select>
        </Field>
        <Button disabled={busy || !changed || !displayName.trim()} type="submit">Salvar alterações</Button>
      </form>

      <div className="detail-actions">
        {confirm === "deactivate" ? (
          <div className="confirm-inline" role="group" aria-label="Confirmar desativação">
            <span>Desativar {user.username}? As sessões abertas caem na hora.</span>
            <Button onClick={() => setConfirm("")} size="sm" variant="ghost">Cancelar</Button>
            <Button disabled={busy} onClick={() => void toggleActive()} size="sm" variant="danger">Confirmar desativação</Button>
          </div>
        ) : user.isActive ? (
          <Button disabled={busy || self} onClick={() => setConfirm("deactivate")} variant="danger">Desativar usuário</Button>
        ) : (
          <Button disabled={busy} onClick={() => void toggleActive()}>Reativar usuário</Button>
        )}
        {confirm === "reset" ? (
          <div className="confirm-inline" role="group" aria-label="Confirmar redefinição">
            <span>Gerar nova senha provisória? A atual deixa de valer e as sessões do usuário são encerradas.</span>
            <Button onClick={() => setConfirm("")} size="sm" variant="ghost">Cancelar</Button>
            <Button disabled={busy} onClick={() => void resetPassword()} size="sm" variant="danger">Confirmar redefinição</Button>
          </div>
        ) : (
          <Button disabled={busy} onClick={() => setConfirm("reset")} variant="secondary">Redefinir senha</Button>
        )}
      </div>

      <h3 className="subheading">Sessões ativas ({sessions.data?.length ?? 0})</h3>
      {sessions.error && <Notice tone="danger">{sessions.error}</Notice>}
      {sessions.data && sessions.data.length === 0 ? (
        <p className="ui-muted">Nenhuma sessão ativa.</p>
      ) : (
        <div className="ui-table-scroll">
          <table className="ui-table ui-table-compact">
            <thead><tr><th>Início</th><th>Última atividade</th><th>IP</th><th>Navegador</th><th /></tr></thead>
            <tbody>
              {(sessions.data ?? []).map((session) => (
                <tr key={session.id}>
                  <td className="ui-nowrap">{formatDateTime(session.createdAt)}</td>
                  <td className="ui-nowrap">{formatDateTime(session.lastSeenAt)}</td>
                  <td>{session.ip ?? "—"}</td>
                  <td className="ui-muted">{session.userAgent ? session.userAgent.slice(0, 60) : "—"}</td>
                  <td><Button disabled={busy} onClick={() => void revokeOne(session.id)} size="sm" variant="ghost">Revogar</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(sessions.data?.length ?? 0) > 0 && (
        <Button disabled={busy} onClick={() => void revokeAll()} variant="secondary">Revogar todas as sessões</Button>
      )}
    </Dialog>
  );
}
