"""Esquema inicial: usuários, sessões, carteiras de operador, operações na chain, auditoria e limite de login.

Cria 6 tabelas, um gatilho que deixa `eventos_auditoria` append-only (UPDATE, DELETE e TRUNCATE) e dá ao papel de
aplicação (`API_PAPEL_APP`, padrão `tcc_app`) só o necessário: sem DELETE em usuários, sessões, carteiras e operações;
só INSERT e SELECT na auditoria. O papel precisa existir antes de migrar.
Reversão: `alembic downgrade base` apaga as 6 tabelas e os dados. Faça backup antes.

Substitui a revisão `0001` da v0.27.0 (nomes em inglês): um banco daquela versão não é migrado, é recriado.

Revisão: ptbr0001
Anterior: nenhuma
"""

from __future__ import annotations

import os
import re

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "ptbr0001"
down_revision = None
branch_labels = None
depends_on = None

_PADRAO_PAPEL = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")


def _papel_app() -> str:
    papel = os.environ.get("API_PAPEL_APP", "tcc_app")
    if not _PADRAO_PAPEL.match(papel):
        raise RuntimeError("API_PAPEL_APP inválido: use letras minúsculas, dígitos e sublinhado.")
    existe = op.get_bind().execute(sa.text("SELECT 1 FROM pg_roles WHERE rolname = :papel"), {"papel": papel}).scalar()
    if not existe:
        raise RuntimeError(
            f"O papel de aplicação {papel!r} não existe: crie-o antes de migrar (docs/banco-de-dados.md)."
        )
    return papel


def _timestamptz(nome: str, *, nullable: bool = False, agora: bool = False) -> sa.Column[object]:
    return sa.Column(
        nome,
        sa.DateTime(timezone=True),
        nullable=nullable,
        server_default=sa.text("now()") if agora else None,
    )


def _pk_uuid() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid(), nullable=False, server_default=sa.text("gen_random_uuid()"))


def upgrade() -> None:
    papel = _papel_app()
    op.create_table(
        "usuarios",
        _pk_uuid(),
        sa.Column("usuario", sa.String(64), nullable=False),
        sa.Column("nome_exibicao", sa.String(120), nullable=False),
        sa.Column("perfil", sa.String(40), nullable=False),
        sa.Column("hash_senha", sa.Text(), nullable=False),
        sa.Column("precisa_trocar_senha", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("ativo", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        _timestamptz("senha_alterada_em", agora=True),
        _timestamptz("ultimo_login_em", nullable=True),
        _timestamptz("criado_em", agora=True),
        sa.Column("criado_por", sa.Uuid(), nullable=True),
        _timestamptz("desativado_em", nullable=True),
        sa.Column("desativado_por", sa.Uuid(), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_usuarios"),
        sa.UniqueConstraint("usuario", name="uq_usuarios_usuario"),
        sa.ForeignKeyConstraint(
            ["criado_por"], ["usuarios.id"], name="fk_usuarios_criado_por_usuarios", ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["desativado_por"], ["usuarios.id"], name="fk_usuarios_desativado_por_usuarios", ondelete="RESTRICT"
        ),
        sa.CheckConstraint("perfil IN ('administrador', 'gerente', 'funcionario')", name="perfil_usuario"),
        sa.CheckConstraint(r"usuario ~ '^[a-z0-9][a-z0-9._-]{2,63}$'", name="formato_usuario"),
        sa.CheckConstraint(
            "(ativo AND desativado_em IS NULL) OR (NOT ativo AND desativado_em IS NOT NULL)",
            name="desativacao_coerente",
        ),
    )

    op.create_table(
        "sessoes",
        _pk_uuid(),
        sa.Column("id_usuario", sa.Uuid(), nullable=False),
        sa.Column("hash_token", sa.LargeBinary(), nullable=False),
        _timestamptz("criado_em", agora=True),
        _timestamptz("ultimo_acesso_em", agora=True),
        _timestamptz("expira_inatividade_em"),
        _timestamptz("expira_em"),
        _timestamptz("revogada_em", nullable=True),
        sa.Column("motivo_revogacao", sa.String(40), nullable=True),
        sa.Column("ip", sa.String(45), nullable=True),
        sa.Column("user_agent", sa.String(256), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_sessoes"),
        sa.UniqueConstraint("hash_token", name="uq_sessoes_hash_token"),
        sa.ForeignKeyConstraint(
            ["id_usuario"], ["usuarios.id"], name="fk_sessoes_id_usuario_usuarios", ondelete="RESTRICT"
        ),
        sa.CheckConstraint("octet_length(hash_token) = 32", name="tamanho_hash"),
    )
    op.create_index(
        "ix_sessoes_ativas_por_usuario", "sessoes", ["id_usuario"], postgresql_where=sa.text("revogada_em IS NULL")
    )

    op.create_table(
        "carteiras",
        _pk_uuid(),
        sa.Column("endereco", sa.String(42), nullable=False),
        sa.Column("rotulo", sa.String(120), nullable=False),
        sa.Column("criado_por", sa.Uuid(), nullable=False),
        _timestamptz("criado_em", agora=True),
        sa.PrimaryKeyConstraint("id", name="pk_carteiras"),
        sa.ForeignKeyConstraint(
            ["criado_por"], ["usuarios.id"], name="fk_carteiras_criado_por_usuarios", ondelete="RESTRICT"
        ),
        sa.CheckConstraint(
            "endereco ~ '^0x[0-9a-fA-F]{40}$' AND lower(endereco) <> '0x0000000000000000000000000000000000000000'",
            name="formato_endereco",
        ),
    )
    op.create_index("uq_carteiras_endereco_minusculo", "carteiras", [sa.text("lower(endereco)")], unique=True)

    op.create_table(
        "operacoes_chain",
        _pk_uuid(),
        sa.Column("tipo", sa.String(40), nullable=False),
        sa.Column("estado", sa.String(40), nullable=False, server_default="pendente"),
        sa.Column("solicitado_por", sa.Uuid(), nullable=False),
        sa.Column("chave_idempotencia", sa.String(80), nullable=False),
        sa.Column("hash_pedido", sa.LargeBinary(), nullable=False),
        sa.Column("parametros", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("epoca_chain", sa.String(120), nullable=False),
        sa.Column("endereco_assinante", sa.String(42), nullable=True),
        sa.Column("nonce", sa.BigInteger(), nullable=True),
        sa.Column("transacao_assinada", sa.LargeBinary(), nullable=True),
        sa.Column("hash_transacao", sa.String(66), nullable=True),
        sa.Column("numero_bloco", sa.BigInteger(), nullable=True),
        sa.Column("resultado", postgresql.JSONB(), nullable=True),
        sa.Column("codigo_erro", sa.String(60), nullable=True),
        sa.Column("mensagem_erro", sa.Text(), nullable=True),
        _timestamptz("criado_em", agora=True),
        _timestamptz("atualizado_em", agora=True),
        _timestamptz("confirmado_em", nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_operacoes_chain"),
        sa.UniqueConstraint(
            "solicitado_por", "chave_idempotencia", name="uq_operacoes_chain_solicitado_por_chave_idempotencia"
        ),
        sa.ForeignKeyConstraint(
            ["solicitado_por"], ["usuarios.id"], name="fk_operacoes_chain_solicitado_por_usuarios", ondelete="RESTRICT"
        ),
        sa.CheckConstraint(
            "tipo IN ('registrar_medidor', 'set_cliente_medidor', 'propor_cliente_medidor', 'aplicar_troca_cliente', "
            "'cancelar_troca_cliente', 'ativar_medidor', 'desativar_medidor', 'set_versao_firmware', "
            "'regularizar_violacao', 'criar_cobranca', 'cancelar_cobranca', 'set_tarifa', 'autorizar_operador', "
            "'revogar_operador')",
            name="tipo_operacao",
        ),
        sa.CheckConstraint(
            "estado IN ('pendente', 'enviada', 'confirmada', 'falhou', 'desconhecida')",
            name="estado_operacao",
        ),
        sa.CheckConstraint(
            "hash_transacao IS NULL OR hash_transacao ~ '^0x[0-9a-f]{64}$'",
            name="formato_hash_transacao",
        ),
        sa.CheckConstraint(
            "estado NOT IN ('enviada', 'confirmada', 'desconhecida') OR hash_transacao IS NOT NULL",
            name="hash_transacao_quando_enviada",
        ),
    )
    # Único entre as que não falharam: um pedido novo idêntico a uma tentativa perdida gera os mesmos bytes (a
    # assinatura é determinística), portanto o mesmo hash.
    op.create_index(
        "uq_operacoes_chain_hash_transacao",
        "operacoes_chain",
        ["hash_transacao"],
        unique=True,
        postgresql_where=sa.text("estado <> 'falhou'"),
    )
    op.create_index(
        "ix_operacoes_chain_solicitado_por_criado_em", "operacoes_chain", ["solicitado_por", sa.text("criado_em DESC")]
    )
    op.create_index(
        "ix_operacoes_chain_abertas",
        "operacoes_chain",
        ["estado"],
        postgresql_where=sa.text("estado IN ('pendente', 'enviada', 'desconhecida')"),
    )

    op.create_table(
        "eventos_auditoria",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        _timestamptz("ocorrido_em", agora=True),
        sa.Column("id_usuario_ator", sa.Uuid(), nullable=True),
        sa.Column("tipo_evento", sa.String(60), nullable=False),
        sa.Column("resultado", sa.String(40), nullable=False),
        sa.Column("tipo_alvo", sa.String(40), nullable=True),
        sa.Column("id_alvo", sa.String(80), nullable=True),
        sa.Column("id_requisicao", sa.String(64), nullable=True),
        sa.Column("ip", sa.String(45), nullable=True),
        sa.Column("user_agent", sa.String(256), nullable=True),
        sa.Column("detalhes", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.PrimaryKeyConstraint("id", name="pk_eventos_auditoria"),
        sa.ForeignKeyConstraint(
            ["id_usuario_ator"],
            ["usuarios.id"],
            name="fk_eventos_auditoria_id_usuario_ator_usuarios",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("resultado IN ('sucesso', 'negado', 'falha')", name="resultado_auditoria"),
    )
    op.create_index("ix_eventos_auditoria_ocorrido_em", "eventos_auditoria", [sa.text("ocorrido_em DESC")])
    op.create_index(
        "ix_eventos_auditoria_tipo_evento_ocorrido_em",
        "eventos_auditoria",
        ["tipo_evento", sa.text("ocorrido_em DESC")],
    )
    op.create_index(
        "ix_eventos_auditoria_id_usuario_ator_ocorrido_em",
        "eventos_auditoria",
        ["id_usuario_ator", sa.text("ocorrido_em DESC")],
    )

    op.create_table(
        "tentativas_limitadas",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("chave", sa.String(80), nullable=False),
        _timestamptz("ocorrida_em", agora=True),
        sa.PrimaryKeyConstraint("id", name="pk_tentativas_limitadas"),
    )
    op.create_index("ix_tentativas_limitadas_chave_ocorrida_em", "tentativas_limitadas", ["chave", "ocorrida_em"])

    # O gatilho vale até para o dono da tabela; o papel de aplicação nem tem UPDATE ou DELETE.
    op.execute(
        """
        CREATE FUNCTION eventos_auditoria_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'eventos_auditoria é append-only: % bloqueado', TG_OP
                USING ERRCODE = 'integrity_constraint_violation';
        END;
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER eventos_auditoria_sem_update_delete BEFORE UPDATE OR DELETE ON eventos_auditoria "
        "FOR EACH ROW EXECUTE FUNCTION eventos_auditoria_append_only()"
    )
    op.execute(
        "CREATE TRIGGER eventos_auditoria_sem_truncate BEFORE TRUNCATE ON eventos_auditoria "
        "FOR EACH STATEMENT EXECUTE FUNCTION eventos_auditoria_append_only()"
    )

    # Menor privilégio para o papel que a API usa em execução; o dono do esquema continua sendo o migrador.
    op.execute(f'GRANT USAGE ON SCHEMA public TO "{papel}"')
    op.execute(f'GRANT SELECT, INSERT, UPDATE ON usuarios, sessoes, carteiras, operacoes_chain TO "{papel}"')
    op.execute(f'GRANT SELECT, INSERT ON eventos_auditoria TO "{papel}"')
    op.execute(f'GRANT SELECT, INSERT, DELETE ON tentativas_limitadas TO "{papel}"')
    op.execute(f'GRANT SELECT ON alembic_version TO "{papel}"')


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS eventos_auditoria_sem_truncate ON eventos_auditoria")
    op.execute("DROP TRIGGER IF EXISTS eventos_auditoria_sem_update_delete ON eventos_auditoria")
    op.execute("DROP FUNCTION IF EXISTS eventos_auditoria_append_only()")
    op.drop_table("tentativas_limitadas")
    op.drop_table("eventos_auditoria")
    op.drop_table("operacoes_chain")
    op.drop_table("carteiras")
    op.drop_table("sessoes")
    op.drop_table("usuarios")
