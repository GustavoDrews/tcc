"""Configuração da API, lida do ambiente (prefixo `API_`) e validada na subida.

O padrão é o perfil restritivo (`production`): desenvolvimento e teste precisam ser pedidos de forma explícita,
então uma variável esquecida nunca relaxa a segurança em silêncio.
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from tcc_api.evm import endereco_checksum

Ambiente = Literal["desenvolvimento", "teste", "producao"]


def caminho_abi_padrao(source: Path) -> Path:
    """ABI versionada do repositório (`services/api/src/tcc_api/config.py` -> raiz = parents[4]).

    Na imagem Docker o arquivo fica em `/app/src/tcc_api/config.py`, sem raiz de repositório acima: lá `API_CAMINHO_ABI`
    aponta para a cópia da imagem e este padrão nem chega a ser usado (mas calculá-lo não pode falhar no import).
    """
    parents = source.resolve().parents
    root = parents[4] if len(parents) > 4 else Path("/")
    return root / "packages" / "abi" / "RegistroEnergia.json"


CAMINHO_ABI_PADRAO = caminho_abi_padrao(Path(__file__))
_PADRAO_ORIGEM = re.compile(r"^https?://[^/\s]+$")


class Configuracao(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="API_", extra="ignore", case_sensitive=False)

    ambiente: Ambiente = "producao"

    # Papel de aplicação do banco (sem superusuário). As migrações usam outro papel (`API_URL_BANCO_MIGRADOR`).
    url_banco: SecretStr
    url_rpc: str
    chain_id: int = 31337
    endereco_registro_energia: str
    caminho_abi: Path = CAMINHO_ABI_PADRAO

    # Chave operacional do relayer: em produção só por arquivo de segredo; a variável direta é para dev/teste.
    chave_privada_relayer_arquivo: Path | None = None
    chave_privada_relayer: SecretStr | None = None

    # Origens exatas aceitas em escritas (CSV). Os dApps usam o mesmo host da API por proxy; a lista não vira CORS.
    origens_permitidas: str = ""
    # Quantas entradas, contadas da direita em X-Forwarded-For, pertencem a proxies nossos (0 = usa o socket).
    saltos_proxy_confiaveis: int = Field(default=0, ge=0, le=5)

    cookie_seguro: bool = True
    sessao_inatividade_minutos: int = Field(default=30, ge=1, le=24 * 60)
    sessao_maxima_horas: int = Field(default=8, ge=1, le=24 * 30)

    login_max_falhas_par: int = Field(default=5, ge=1)
    login_max_falhas_ip: int = Field(default=30, ge=1)
    login_janela_minutos: int = Field(default=15, ge=1)

    recibo_prazo_segundos: float = Field(default=20.0, gt=0)
    # O RPC Gateway limita 1200 chamadas/min por IP: sondar o recibo a cada segundo sobra.
    recibo_intervalo_segundos: float = Field(default=1.0, ge=0.1)
    # Operação enviada que sumiu da cadeia: depois deste tempo repete-se o envio (mesmos bytes, então é seguro)...
    reenviar_apos_segundos: int = Field(default=30, ge=1)
    # ...e depois deste, a operação é dada como perdida (o usuário repete com nova chave de idempotência).
    descartar_operacao_apos_segundos: int = Field(default=600, ge=30)

    # Padrões do argon2-cffi (perfil de baixa memória da RFC 9106). Testes reduzem os custos.
    argon2_custo_tempo: int = Field(default=3, ge=1)
    argon2_memoria_kib: int = Field(default=65536, ge=8)
    argon2_paralelismo: int = Field(default=4, ge=1)

    docs_habilitada: bool = False
    nivel_log: str = "INFO"

    @field_validator("url_banco")
    @classmethod
    def _url_banco_usa_psycopg(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().startswith("postgresql+psycopg://"):
            raise ValueError("deve começar com postgresql+psycopg://")
        return value

    @field_validator("endereco_registro_energia")
    @classmethod
    def _endereco_registro_valido(cls, value: str) -> str:
        try:
            return endereco_checksum(value)
        except ValueError as erro:
            raise ValueError(f"endereço EVM inválido: {erro}") from erro

    @field_validator("origens_permitidas")
    @classmethod
    def _origens_exatas(cls, value: str) -> str:
        for origem in (item.strip() for item in value.split(",") if item.strip()):
            if not _PADRAO_ORIGEM.match(origem):
                raise ValueError(f"origem inválida: {origem!r} (use esquema://host[:porta], sem caminho)")
        return value

    @property
    def origens(self) -> frozenset[str]:
        """Origens permitidas, sem barra final."""
        return frozenset(item.strip().rstrip("/") for item in self.origens_permitidas.split(",") if item.strip())

    @property
    def is_producao(self) -> bool:
        return self.ambiente == "producao"

    @property
    def nome_cookie_sessao(self) -> str:
        # O prefixo __Host- exige Secure, Path=/ e nenhum Domain: o cookie fica preso ao host exato.
        return "__Host-sessao" if self.cookie_seguro else "sessao"

    @model_validator(mode="after")
    def _conferir_regras_ambiente(self) -> Self:
        if self.chave_privada_relayer is not None and self.chave_privada_relayer_arquivo is not None:
            raise ValueError("informe a chave do relayer por arquivo OU por variável, não pelos dois")
        if (
            self.ambiente != "teste"
            and self.chave_privada_relayer is None
            and self.chave_privada_relayer_arquivo is None
        ):
            raise ValueError(
                "API_CHAVE_PRIVADA_RELAYER_ARQUIVO é obrigatório (a variável direta só vale em desenvolvimento)"
            )
        if self.ambiente == "producao":
            problemas: list[str] = []
            if not self.cookie_seguro:
                problemas.append("API_COOKIE_SEGURO=false não é permitido em produção")
            if self.chave_privada_relayer is not None:
                problemas.append("em produção a chave do relayer vem só de API_CHAVE_PRIVADA_RELAYER_ARQUIVO")
            if not self.origens:
                problemas.append("API_ORIGENS_PERMITIDAS é obrigatório em produção")
            if any(not origem.startswith("https://") for origem in self.origens):
                problemas.append("API_ORIGENS_PERMITIDAS deve usar https:// em produção")
            if self.docs_habilitada:
                problemas.append("API_DOCS_HABILITADA=true não é permitido em produção")
            if problemas:
                raise ValueError("; ".join(problemas))
        return self


@lru_cache
def get_configuracao() -> Configuracao:
    return Configuracao()  # os campos obrigatórios vêm do ambiente
