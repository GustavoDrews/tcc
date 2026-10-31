"""Modelo relacional (6 tabelas). A cadeia continua sendo a fonte de verdade de medidores, clientes e cobranças:
aqui ficam só usuários, sessões, carteiras de operador, operações pedidas à cadeia, auditoria e limite de login.

Nada é apagado: usuários são desativados, operações e auditoria só crescem.
"""

from __future__ import annotations

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Identity,
    Index,
    LargeBinary,
    MetaData,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

CONVENCAO_NOMES = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=CONVENCAO_NOMES)


class Perfil(enum.StrEnum):
    ADMINISTRADOR = "administrador"
    GERENTE = "gerente"
    FUNCIONARIO = "funcionario"


class TipoOperacao(enum.StrEnum):
    # Executadas pelo relayer (chave de operador).
    REGISTRAR_MEDIDOR = "registrar_medidor"
    SET_CLIENTE_MEDIDOR = "set_cliente_medidor"
    PROPOR_CLIENTE_MEDIDOR = "propor_cliente_medidor"
    APLICAR_TROCA_CLIENTE = "aplicar_troca_cliente"
    CANCELAR_TROCA_CLIENTE = "cancelar_troca_cliente"
    ATIVAR_MEDIDOR = "ativar_medidor"
    DESATIVAR_MEDIDOR = "desativar_medidor"
    SET_VERSAO_FIRMWARE = "set_versao_firmware"
    REGULARIZAR_VIOLACAO = "regularizar_violacao"
    CRIAR_COBRANCA = "criar_cobranca"
    CANCELAR_COBRANCA = "cancelar_cobranca"
    # Assinadas pelo owner no navegador; a API só confere a evidência e registra.
    SET_TARIFA = "set_tarifa"
    AUTORIZAR_OPERADOR = "autorizar_operador"
    REVOGAR_OPERADOR = "revogar_operador"


class EstadoOperacao(enum.StrEnum):
    PENDENTE = "pendente"
    ENVIADA = "enviada"
    CONFIRMADA = "confirmada"
    FALHOU = "falhou"
    DESCONHECIDA = "desconhecida"


class ResultadoAuditoria(enum.StrEnum):
    SUCESSO = "sucesso"
    NEGADO = "negado"
    FALHA = "falha"


def _enum(python_enum: type[enum.StrEnum], name: str) -> Enum:
    # VARCHAR + CHECK (sem tipo nativo do PostgreSQL): acrescentar um valor depois é uma migração simples.
    return Enum(
        python_enum,
        name=name,
        native_enum=False,
        create_constraint=True,
        length=40,
        values_callable=lambda members: [member.value for member in members],
    )


def _agora() -> Any:
    return func.now()


class Usuario(Base):
    __tablename__ = "usuarios"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    usuario: Mapped[str] = mapped_column(String(64), nullable=False)
    nome_exibicao: Mapped[str] = mapped_column(String(120), nullable=False)
    perfil: Mapped[Perfil] = mapped_column(_enum(Perfil, "perfil_usuario"), nullable=False)
    hash_senha: Mapped[str] = mapped_column(Text, nullable=False)
    precisa_trocar_senha: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    ativo: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    senha_alterada_em: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=_agora()
    )
    ultimo_login_em: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_agora())
    criado_por: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("usuarios.id", ondelete="RESTRICT"))
    desativado_em: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    desativado_por: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("usuarios.id", ondelete="RESTRICT"))

    __table_args__ = (
        UniqueConstraint("usuario"),
        CheckConstraint(r"usuario ~ '^[a-z0-9][a-z0-9._-]{2,63}$'", name="formato_usuario"),
        CheckConstraint(
            "(ativo AND desativado_em IS NULL) OR (NOT ativo AND desativado_em IS NOT NULL)",
            name="desativacao_coerente",
        ),
    )


class Sessao(Base):
    __tablename__ = "sessoes"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    id_usuario: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("usuarios.id", ondelete="RESTRICT"), nullable=False)
    # Só o SHA-256 do token do cookie fica no banco. O token CSRF é derivado dele por HMAC e não é gravado.
    hash_token: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_agora())
    ultimo_acesso_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_agora())
    expira_inatividade_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expira_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revogada_em: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    motivo_revogacao: Mapped[str | None] = mapped_column(String(40))
    ip: Mapped[str | None] = mapped_column(String(45))
    user_agent: Mapped[str | None] = mapped_column(String(256))

    __table_args__ = (
        UniqueConstraint("hash_token"),
        CheckConstraint("octet_length(hash_token) = 32", name="tamanho_hash"),
        Index("ix_sessoes_ativas_por_usuario", "id_usuario", postgresql_where=text("revogada_em IS NULL")),
    )


class Carteira(Base):
    """Carteira de operador cadastrada pelo administrador. A autorização vale no contrato (`operadoresAutorizados`):
    aqui ficam só endereço, rótulo e autor, e o estado é sempre lido da cadeia."""

    __tablename__ = "carteiras"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    endereco: Mapped[str] = mapped_column(String(42), nullable=False)
    rotulo: Mapped[str] = mapped_column(String(120), nullable=False)
    criado_por: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("usuarios.id", ondelete="RESTRICT"), nullable=False)
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_agora())

    __table_args__ = (
        CheckConstraint(
            "endereco ~ '^0x[0-9a-fA-F]{40}$' AND lower(endereco) <> '0x0000000000000000000000000000000000000000'",
            name="formato_endereco",
        ),
        Index("uq_carteiras_endereco_minusculo", func.lower(endereco), unique=True),
    )


class OperacaoChain(Base):
    """Pedido de um funcionário à cadeia (ou transação do owner informada por um administrador)."""

    __tablename__ = "operacoes_chain"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("gen_random_uuid()"))
    tipo: Mapped[TipoOperacao] = mapped_column(_enum(TipoOperacao, "tipo_operacao"), nullable=False)
    estado: Mapped[EstadoOperacao] = mapped_column(
        _enum(EstadoOperacao, "estado_operacao"), nullable=False, server_default=EstadoOperacao.PENDENTE.value
    )
    solicitado_por: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("usuarios.id", ondelete="RESTRICT"), nullable=False
    )
    chave_idempotencia: Mapped[str] = mapped_column(String(80), nullable=False)
    hash_pedido: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    # Parâmetros do pedido, sem segredo algum (endereços, ids, motivos).
    parametros: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    # Identifica a cadeia (id, hash do bloco 0, contrato): `subir.sh` e `--fresh` recriam a cadeia com o banco intacto.
    epoca_chain: Mapped[str] = mapped_column(String(120), nullable=False)
    endereco_assinante: Mapped[str | None] = mapped_column(String(42))
    nonce: Mapped[int | None] = mapped_column(BigInteger)
    # Transação assinada, gravada antes do envio: reenviar os mesmos bytes é seguro; reassinar duplicaria.
    transacao_assinada: Mapped[bytes | None] = mapped_column(LargeBinary)
    hash_transacao: Mapped[str | None] = mapped_column(String(66))
    numero_bloco: Mapped[int | None] = mapped_column(BigInteger)
    resultado: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    codigo_erro: Mapped[str | None] = mapped_column(String(60))
    mensagem_erro: Mapped[str | None] = mapped_column(Text)
    criado_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_agora())
    atualizado_em: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=_agora(), onupdate=_agora()
    )
    confirmado_em: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("solicitado_por", "chave_idempotencia"),
        CheckConstraint("hash_transacao IS NULL OR hash_transacao ~ '^0x[0-9a-f]{64}$'", name="formato_hash_transacao"),
        CheckConstraint(
            "estado NOT IN ('enviada', 'confirmada', 'desconhecida') OR hash_transacao IS NOT NULL",
            name="hash_transacao_quando_enviada",
        ),
        # Único entre as que não falharam: repetir uma tentativa perdida gera os mesmos bytes (assinatura
        # determinística), portanto o mesmo hash.
        Index(
            "uq_operacoes_chain_hash_transacao",
            "hash_transacao",
            unique=True,
            postgresql_where=text("estado <> 'falhou'"),
        ),
        Index("ix_operacoes_chain_solicitado_por_criado_em", "solicitado_por", text("criado_em DESC")),
        Index(
            "ix_operacoes_chain_abertas",
            "estado",
            postgresql_where=text("estado IN ('pendente', 'enviada', 'desconhecida')"),
        ),
    )


class EventoAuditoria(Base):
    """Trilha append-only (o banco recusa UPDATE, DELETE e TRUNCATE). `detalhes` só recebe chaves permitidas."""

    __tablename__ = "eventos_auditoria"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    ocorrido_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_agora())
    id_usuario_ator: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("usuarios.id", ondelete="RESTRICT"))
    tipo_evento: Mapped[str] = mapped_column(String(60), nullable=False)
    resultado: Mapped[ResultadoAuditoria] = mapped_column(
        _enum(ResultadoAuditoria, "resultado_auditoria"), nullable=False
    )
    tipo_alvo: Mapped[str | None] = mapped_column(String(40))
    id_alvo: Mapped[str | None] = mapped_column(String(80))
    id_requisicao: Mapped[str | None] = mapped_column(String(64))
    ip: Mapped[str | None] = mapped_column(String(45))
    user_agent: Mapped[str | None] = mapped_column(String(256))
    detalhes: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))

    __table_args__ = (
        Index("ix_eventos_auditoria_ocorrido_em", text("ocorrido_em DESC")),
        Index("ix_eventos_auditoria_tipo_evento_ocorrido_em", "tipo_evento", text("ocorrido_em DESC")),
        Index("ix_eventos_auditoria_id_usuario_ator_ocorrido_em", "id_usuario_ator", text("ocorrido_em DESC")),
    )


class TentativaLimitada(Base):
    """Falhas de login recentes. `chave` é um hash (usuário+IP ou IP): nunca o nome de usuário em claro."""

    __tablename__ = "tentativas_limitadas"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    chave: Mapped[str] = mapped_column(String(80), nullable=False)
    ocorrida_em: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=_agora())

    __table_args__ = (Index("ix_tentativas_limitadas_chave_ocorrida_em", "chave", "ocorrida_em"),)
