"""Fixtures de integração: PostgreSQL real, um banco novo por teste clonado de um template já migrado.

Sem TEST_DATABASE_URL (ou com uma URL insegura) os testes FALHAM; integração nunca aparece como "skipped".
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

from tcc_api.config import Settings
from tcc_api.main import create_app
from tcc_api.models import Role, User
from tcc_api.security.passwords import PasswordHasher
from tests.integration import chain_env as chain_module
from tests.integration.chain_env import ChainEnv
from tests.support import UnsafeTestDatabaseError, require_test_anvil, require_test_database, run_alembic

APP_ROLE = "tcc_app_test"
REGISTRY_ADDRESS = "0x5FbDB2315678afecb367f032d93F642f64180aa3"


@dataclass(frozen=True)
class Database:
    name: str
    admin_url: str  # superusuário: preparação e migrações
    app_url: str  # papel de aplicação, o mesmo tipo de acesso que a API tem em execução


def _render(url: URL) -> str:
    return url.render_as_string(hide_password=False)


@pytest.fixture(scope="session")
def admin_url() -> URL:
    try:
        return require_test_database(os.environ.get("TEST_DATABASE_URL"))
    except UnsafeTestDatabaseError as error:
        pytest.fail(str(error), pytrace=False)


@pytest.fixture(scope="session")
def app_password() -> str:
    return secrets.token_hex(16)


@pytest.fixture(scope="session")
def maintenance_engine(admin_url: URL) -> Iterator[Engine]:
    engine = create_engine(admin_url, isolation_level="AUTOCOMMIT")
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def template_database(admin_url: URL, app_password: str, maintenance_engine: Engine) -> Iterator[str]:
    name = f"tcc_api_tpl_{uuid.uuid4().hex[:8]}_test"
    with maintenance_engine.connect() as connection:
        exists = connection.execute(text("SELECT 1 FROM pg_roles WHERE rolname = :role"), {"role": APP_ROLE}).scalar()
        verb = "ALTER" if exists else "CREATE"
        connection.execute(
            text(f"{verb} ROLE {APP_ROLE} LOGIN PASSWORD '{app_password}' NOSUPERUSER NOCREATEDB NOCREATEROLE")
        )
        connection.execute(text(f'CREATE DATABASE "{name}"'))
    run_alembic("upgrade", "head", admin_url=_render(admin_url.set(database=name)), app_role=APP_ROLE)
    yield name
    with maintenance_engine.connect() as connection:
        connection.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest.fixture
def database(
    admin_url: URL, app_password: str, maintenance_engine: Engine, template_database: str
) -> Iterator[Database]:
    name = f"tcc_api_{uuid.uuid4().hex[:12]}_test"
    with maintenance_engine.connect() as connection:
        connection.execute(text(f'CREATE DATABASE "{name}" TEMPLATE "{template_database}"'))
    yield Database(
        name=name,
        admin_url=_render(admin_url.set(database=name)),
        app_url=_render(admin_url.set(database=name, username=APP_ROLE, password=app_password)),
    )
    with maintenance_engine.connect() as connection:
        connection.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


@pytest.fixture
def settings(database: Database) -> Settings:
    return Settings(
        environment="test",
        database_url=database.app_url,  # type: ignore[arg-type]  # pydantic converte str para SecretStr
        rpc_url="http://127.0.0.1:1",  # E1 não fala com a cadeia
        energy_registry_address=REGISTRY_ADDRESS,
        allowed_origins="http://testserver",
        cookie_secure=False,
        # Custos mínimos do Argon2 só nos testes.
        argon2_time_cost=1,
        argon2_memory_kib=8,
        argon2_parallelism=1,
    )


class FakeClock:
    """Relógio da API controlável: sessões, prazos e janelas do limite de login andam só quando o teste manda."""

    def __init__(self) -> None:
        self.current = datetime(2026, 10, 29, 12, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.current

    def advance(self, **delta: float) -> None:
        self.current += timedelta(**delta)


ORIGIN = "http://testserver"
DEFAULT_PASSWORD = "senha-de-teste-1234"


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def client(settings: Settings, clock: FakeClock) -> Iterator[TestClient]:
    """Cliente que se comporta como o navegador do portal: sempre manda a Origin do próprio dApp."""
    app = create_app(settings)
    app.state.clock = clock
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as test_client:
        yield test_client


@pytest.fixture
def bare_client(client: TestClient) -> Iterator[TestClient]:
    """Mesma API, sem cabeçalho Origin (cliente que não é navegador) e sem os cookies do `client`."""
    with TestClient(client.app, base_url=ORIGIN) as test_client:
        yield test_client


@pytest.fixture
def hasher(settings: Settings) -> PasswordHasher:
    return PasswordHasher(
        time_cost=settings.argon2_time_cost,
        memory_kib=settings.argon2_memory_kib,
        parallelism=settings.argon2_parallelism,
    )


@dataclass(frozen=True)
class Account:
    id: uuid.UUID
    username: str
    password: str
    role: Role


@pytest.fixture
def make_user(database: Database, hasher: PasswordHasher) -> Iterator[Callable[..., Account]]:
    """Cria um usuário direto no banco (como o migrador), sem passar pela API."""
    engine = create_engine(database.admin_url)

    def factory(
        *,
        role: Role = Role.EMPLOYEE,
        username: str | None = None,
        password: str = DEFAULT_PASSWORD,
        is_active: bool = True,
        must_change_password: bool = False,
        password_hash: str | None = None,
    ) -> Account:
        name = username or f"{role.value}-{uuid.uuid4().hex[:8]}"
        with Session(engine) as session:
            user = User(
                username=name,
                display_name=f"Usuário {name}",
                role=role,
                password_hash=password_hash or hasher.hash(password),
                must_change_password=must_change_password,
                is_active=is_active,
                deactivated_at=None if is_active else datetime(2026, 1, 1, tzinfo=UTC),
            )
            session.add(user)
            session.commit()
            return Account(id=user.id, username=name, password=password, role=role)

    yield factory
    engine.dispose()


# -- Cadeia (Anvil efêmero) ----------------------------------------------------------------------------------
@pytest.fixture(scope="session")
def anvil_url() -> str:
    try:
        return require_test_anvil(os.environ.get("TEST_ANVIL_RPC_URL"))
    except UnsafeTestDatabaseError as error:
        pytest.fail(str(error), pytrace=False)


@pytest.fixture
def chain_env(anvil_url: str) -> Iterator[ChainEnv]:
    env = chain_module.deploy(anvil_url)
    yield env
    env.set_automine(True)  # um teste que desligou a mineração não pode afetar o próximo


@pytest.fixture
def chain_settings(database: Database, chain_env: ChainEnv) -> Settings:
    return Settings(
        environment="test",
        database_url=database.app_url,  # type: ignore[arg-type]
        rpc_url=chain_env.url,
        energy_registry_address=chain_env.address,
        relayer_private_key=chain_env.relayer.key.hex(),  # type: ignore[arg-type]
        allowed_origins=ORIGIN,
        cookie_secure=False,
        argon2_time_cost=1,
        argon2_memory_kib=8,
        argon2_parallelism=1,
        receipt_timeout_seconds=3,
        receipt_poll_seconds=0.1,
        rebroadcast_after_seconds=5,
        operation_drop_after_seconds=60,
    )


@pytest.fixture
def chain_client(chain_settings: Settings, clock: FakeClock) -> Iterator[TestClient]:
    app = create_app(chain_settings)
    app.state.clock = clock
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as test_client:
        yield test_client
