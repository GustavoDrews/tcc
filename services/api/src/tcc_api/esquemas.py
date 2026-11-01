"""Corpos de requisição e resposta (JSON em camelCase, como o restante do projeto).

Requisições rejeitam campos desconhecidos: um `perfil` enviado no corpo onde não é esperado vira 422, não é ignorado.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from pydantic.alias_generators import to_camel

from tcc_api.chain.codificacao import PADRAO_ID_DISPOSITIVO, texto_para_bytes32
from tcc_api.evm import endereco_checksum
from tcc_api.modelos import EstadoOperacao, Perfil, TipoOperacao


class ModeloResposta(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)


class ModeloPedido(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class PedidoLogin(ModeloPedido):
    usuario: str = Field(min_length=1, max_length=64)
    senha: str = Field(min_length=1, max_length=256)


class PedidoTrocaSenha(ModeloPedido):
    senha_atual: str = Field(min_length=1, max_length=256)
    nova_senha: str = Field(min_length=1, max_length=256)


class UsuarioSaida(ModeloResposta):
    id: uuid.UUID
    usuario: str
    nome_exibicao: str
    perfil: Perfil
    precisa_trocar_senha: bool


class SessaoSaida(ModeloResposta):
    usuario: UsuarioSaida
    permissoes: list[str]
    token_csrf: str
    expira_inatividade_em: datetime
    expira_em: datetime


# -- Administração de usuários ---------------------------------------------------------------------------------------
PADRAO_USUARIO = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")


class UsuarioNovo(ModeloPedido):
    usuario: str
    nome_exibicao: str = Field(min_length=1, max_length=120)
    perfil: Perfil

    @field_validator("usuario", mode="before")
    @classmethod
    def _normalizar_usuario(cls, value: object) -> object:
        return value.strip().lower() if isinstance(value, str) else value

    @field_validator("usuario")
    @classmethod
    def _conferir_usuario(cls, value: str) -> str:
        if not PADRAO_USUARIO.match(value):
            raise ValueError("use 3 a 64 caracteres: letras minúsculas, dígitos, '.', '_' ou '-'")
        return value


class UsuarioAlteracao(ModeloPedido):
    nome_exibicao: str | None = Field(default=None, min_length=1, max_length=120)
    perfil: Perfil | None = None

    @model_validator(mode="after")
    def _algo_para_mudar(self) -> Self:
        if self.nome_exibicao is None and self.perfil is None:
            raise ValueError("informe displayName ou perfil")
        return self


class UsuarioAdminSaida(ModeloResposta):
    id: uuid.UUID
    usuario: str
    nome_exibicao: str
    perfil: Perfil
    ativo: bool
    precisa_trocar_senha: bool
    ultimo_login_em: datetime | None
    criado_em: datetime
    criado_por: uuid.UUID | None
    desativado_em: datetime | None


class UsuarioCriado(ModeloResposta):
    usuario: UsuarioAdminSaida
    senha_provisoria: str


class SenhaProvisoria(ModeloResposta):
    senha_provisoria: str


class SessaoAdminSaida(ModeloResposta):
    id: uuid.UUID
    criado_em: datetime
    ultimo_acesso_em: datetime
    expira_inatividade_em: datetime
    expira_em: datetime
    revogada_em: datetime | None
    motivo_revogacao: str | None
    ip: str | None
    user_agent: str | None


class SessoesRevogadas(ModeloResposta):
    revogadas: int


class EventoAuditoriaSaida(ModeloResposta):
    id: int
    ocorrido_em: datetime
    id_usuario_ator: uuid.UUID | None
    tipo_evento: str
    resultado: str
    tipo_alvo: str | None
    id_alvo: str | None
    id_requisicao: str | None
    ip: str | None
    user_agent: str | None
    detalhes: dict[str, Any]


# -- Operações on-chain (relayer) -------------------------------------------------------------------------------------
LIMITE_UINT = 2**256


EnderecoEvm = Annotated[str, AfterValidator(endereco_checksum)]
InteiroSemSinal = Annotated[int, Field(ge=0, lt=LIMITE_UINT)]
InteiroPositivo = Annotated[int, Field(ge=1, lt=LIMITE_UINT)]
Motivo = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=280)]


class PedidoRegistrarMedidor(ModeloPedido):
    id_dispositivo: str
    identidade_dispositivo: str
    # major * 10000 + minor * 100 + patch; só informativa (o contrato exige apenas valor diferente de zero).
    versao_firmware: Annotated[int, Field(ge=1, le=99_999_999)]

    @field_validator("id_dispositivo")
    @classmethod
    def _conferir_id_dispositivo(cls, value: str) -> str:
        if not PADRAO_ID_DISPOSITIVO.match(value):
            raise ValueError("use 1 a 32 caracteres: letras, dígitos, '.', '_' ou '-', começando por letra ou dígito")
        return value

    @field_validator("identidade_dispositivo")
    @classmethod
    def _conferir_identidade_dispositivo(cls, value: str) -> str:
        value = value.strip()
        try:
            texto_para_bytes32(value)
        except ValueError as erro:
            raise ValueError(str(erro)) from erro
        return value


class PedidoCliente(ModeloPedido):
    cliente: EnderecoEvm


class PedidoVersaoFirmware(ModeloPedido):
    versao_firmware: Annotated[int, Field(ge=1, le=99_999_999)]


class PedidoMotivo(ModeloPedido):
    motivo: Motivo


class PedidoCriarCobranca(ModeloPedido):
    id_medidor: InteiroPositivo
    indice_leitura_inicial: InteiroSemSinal
    indice_leitura_final: InteiroSemSinal
    vencimento: InteiroPositivo


class OperacaoSaida(ModeloResposta):
    id: uuid.UUID
    tipo: TipoOperacao
    estado: EstadoOperacao
    solicitado_por: uuid.UUID
    usuario_solicitante: str
    parametros: dict[str, Any]
    endereco_assinante: str | None
    nonce: int | None
    hash_transacao: str | None
    numero_bloco: int | None
    resultado: dict[str, Any] | None
    codigo_erro: str | None
    mensagem_erro: str | None
    criado_em: datetime
    atualizado_em: datetime
    confirmado_em: datetime | None


# -- Carteiras de operador e governança --------------------------------------------------------------------------------
class CarteiraNova(ModeloPedido):
    endereco: EnderecoEvm
    rotulo: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class CarteiraSaida(ModeloResposta):
    id: uuid.UUID
    endereco: str
    rotulo: str
    criado_por: uuid.UUID
    criado_em: datetime
    # Lidos do contrato a cada consulta (a autorização vale na cadeia, não neste cadastro).
    autorizada: bool
    is_relayer: bool


class ConfirmacaoGovernanca(ModeloPedido):
    hash_transacao: Annotated[str, Field(pattern=r"^0x[0-9a-fA-F]{64}$")]


class EstadoRelayer(ModeloResposta):
    endereco: str | None
    autorizada: bool
    is_owner: bool


class EstadoChain(ModeloResposta):
    chain_id: int
    endereco_registro: str
    owner: str
    pausado: bool
    tarifa_wei_por_wh: str
    relayer: EstadoRelayer
