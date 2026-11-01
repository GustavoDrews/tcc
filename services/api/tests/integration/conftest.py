"""Fixtures de integração: PostgreSQL real, um banco novo por teste clonado de um template já migrado.

Sem TESTE_URL_BANCO (ou com uma URL insegura) os testes FALHAM; integração nunca aparece como "skipped".
"""

from __future__ import annotations

import os
import secrets
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session

from tcc_api.config import Configuracao
from tcc_api.main import criar_app
from tcc_api.modelos import Perfil, Usuario
from tcc_api.security.senhas import HasherSenha
from tests.integration import ambiente_chain as modulo_chain
from tests.integration.ambiente_chain import AmbienteChain
from tests.suporte import BancoTesteInseguro, exigir_anvil_teste, exigir_banco_teste, rodar_alembic

PAPEL_APP = "tcc_app_test"
ENDERECO_REGISTRO = "0x5FbDB2315678afecb367f032d93F642f64180aa3"


@dataclass(frozen=True)
class Banco:
    name: str
    url_admin: str  # superusuário: preparação e migrações
    url_app: str  # papel de aplicação, o mesmo tipo de acesso que a API tem em execução


def _renderizar(url: URL) -> str:
    return url.render_as_string(hide_password=False)


@pytest.fixture(scope="session")
def url_admin() -> URL:
    try:
        return exigir_banco_teste(os.environ.get("TESTE_URL_BANCO"))
    except BancoTesteInseguro as erro:
        pytest.fail(str(erro), pytrace=False)


@pytest.fixture(scope="session")
def senha_app() -> str:
    return secrets.token_hex(16)


@pytest.fixture(scope="session")
def engine_manutencao(url_admin: URL) -> Iterator[Engine]:
    engine = create_engine(url_admin, isolation_level="AUTOCOMMIT")
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def banco_modelo(url_admin: URL, senha_app: str, engine_manutencao: Engine) -> Iterator[str]:
    name = f"tcc_api_tpl_{uuid.uuid4().hex[:8]}_test"
    with engine_manutencao.connect() as conexao:
        existe = conexao.execute(text("SELECT 1 FROM pg_roles WHERE rolname = :papel"), {"papel": PAPEL_APP}).scalar()
        verbo = "ALTER" if existe else "CREATE"
        conexao.execute(
            text(f"{verbo} ROLE {PAPEL_APP} LOGIN PASSWORD '{senha_app}' NOSUPERUSER NOCREATEDB NOCREATEROLE")
        )
        conexao.execute(text(f'CREATE DATABASE "{name}"'))
    rodar_alembic("upgrade", "head", url_admin=_renderizar(url_admin.set(database=name)), papel_app=PAPEL_APP)
    yield name
    with engine_manutencao.connect() as conexao:
        conexao.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest.fixture
def banco(url_admin: URL, senha_app: str, engine_manutencao: Engine, banco_modelo: str) -> Iterator[Banco]:
    name = f"tcc_api_{uuid.uuid4().hex[:12]}_test"
    with engine_manutencao.connect() as conexao:
        conexao.execute(text(f'CREATE DATABASE "{name}" TEMPLATE "{banco_modelo}"'))
    yield Banco(
        name=name,
        url_admin=_renderizar(url_admin.set(database=name)),
        url_app=_renderizar(url_admin.set(database=name, username=PAPEL_APP, password=senha_app)),
    )
    with engine_manutencao.connect() as conexao:
        conexao.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest.fixture
def configuracao(banco: Banco) -> Configuracao:
    return Configuracao(
        ambiente="teste",
        url_banco=banco.url_app,  # type: ignore[arg-type]  # pydantic converte str para SecretStr
        url_rpc="http://127.0.0.1:1",  # E1 não fala com a cadeia
        endereco_registro_energia=ENDERECO_REGISTRO,
        origens_permitidas="http://testserver",
        cookie_seguro=False,
        # Custos mínimos do Argon2 só nos testes.
        argon2_custo_tempo=1,
        argon2_memoria_kib=8,
        argon2_paralelismo=1,
    )


class RelogioFalso:
    """Relógio da API controlável: sessões, prazos e janelas do limite de login andam só quando o teste manda."""

    def __init__(self) -> None:
        self.current = datetime(2026, 10, 29, 12, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.current

    def avancar(self, **delta: float) -> None:
        self.current += timedelta(**delta)


ORIGEM = "http://testserver"
SENHA_PADRAO = "senha-de-teste-1234"


@pytest.fixture
def relogio() -> RelogioFalso:
    return RelogioFalso()


@pytest.fixture
def navegador_teste(configuracao: Configuracao, relogio: RelogioFalso) -> Iterator[TestClient]:
    """Cliente que se comporta como o navegador do portal: sempre manda a Origin do próprio dApp."""
    app = criar_app(configuracao)
    app.state.relogio = relogio
    with TestClient(app, base_url=ORIGEM, headers={"Origin": ORIGEM}) as test_client:
        yield test_client


@pytest.fixture
def navegador_cru(navegador_teste: TestClient) -> Iterator[TestClient]:
    """Mesma API, sem cabeçalho Origin (cliente que não é navegador) e sem os cookies do `navegador_teste`."""
    with TestClient(navegador_teste.app, base_url=ORIGEM) as test_client:
        yield test_client


@pytest.fixture
def hasher(configuracao: Configuracao) -> HasherSenha:
    return HasherSenha(
        custo_tempo=configuracao.argon2_custo_tempo,
        memoria_kib=configuracao.argon2_memoria_kib,
        paralelismo=configuracao.argon2_paralelismo,
    )


@dataclass(frozen=True)
class Account:
    id: uuid.UUID
    usuario: str
    senha: str
    perfil: Perfil


@pytest.fixture
def novo_usuario(banco: Banco, hasher: HasherSenha) -> Iterator[Callable[..., Account]]:
    """Cria um usuário direto no banco (como o migrador), sem passar pela API."""
    engine = create_engine(banco.url_admin)

    def factory(
        *,
        perfil: Perfil = Perfil.FUNCIONARIO,
        usuario: str | None = None,
        senha: str = SENHA_PADRAO,
        ativo: bool = True,
        precisa_trocar_senha: bool = False,
        hash_senha: str | None = None,
    ) -> Account:
        name = usuario or f"{perfil.value}-{uuid.uuid4().hex[:8]}"
        with Session(engine) as sessao:
            usuario = Usuario(
                usuario=name,
                nome_exibicao=f"Usuário {name}",
                perfil=perfil,
                hash_senha=hash_senha or hasher.hash(senha),
                precisa_trocar_senha=precisa_trocar_senha,
                ativo=ativo,
                desativado_em=None if ativo else datetime(2026, 1, 1, tzinfo=UTC),
            )
            sessao.add(usuario)
            sessao.commit()
            return Account(id=usuario.id, usuario=name, senha=senha, perfil=perfil)

    yield factory
    engine.dispose()


# -- Cadeia (Anvil efêmero) ----------------------------------------------------------------------------------
@pytest.fixture(scope="session")
def url_anvil() -> str:
    try:
        return exigir_anvil_teste(os.environ.get("TESTE_URL_RPC_ANVIL"))
    except BancoTesteInseguro as erro:
        pytest.fail(str(erro), pytrace=False)


@pytest.fixture
def ambiente_chain(url_anvil: str) -> Iterator[AmbienteChain]:
    env = modulo_chain.deploy(url_anvil)
    yield env
    env.set_automine(True)  # um teste que desligou a mineração não pode afetar o próximo


@pytest.fixture
def configuracao_chain(banco: Banco, ambiente_chain: AmbienteChain) -> Configuracao:
    return Configuracao(
        ambiente="teste",
        url_banco=banco.url_app,  # type: ignore[arg-type]
        url_rpc=ambiente_chain.url,
        endereco_registro_energia=ambiente_chain.endereco,
        chave_privada_relayer=ambiente_chain.relayer.key.hex(),  # type: ignore[arg-type]
        origens_permitidas=ORIGEM,
        cookie_seguro=False,
        argon2_custo_tempo=1,
        argon2_memoria_kib=8,
        argon2_paralelismo=1,
        recibo_prazo_segundos=3,
        recibo_intervalo_segundos=0.1,
        reenviar_apos_segundos=5,
        descartar_operacao_apos_segundos=60,
    )


@pytest.fixture
def cliente_chain(configuracao_chain: Configuracao, relogio: RelogioFalso) -> Iterator[TestClient]:
    app = criar_app(configuracao_chain)
    app.state.relogio = relogio
    with TestClient(app, base_url=ORIGEM, headers={"Origin": ORIGEM}) as test_client:
        yield test_client
