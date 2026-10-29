"""Comandos de operação. Uso: `python -m tcc_api.cli <comando>`.

- `bootstrap-admin`: cria o primeiro administrador. Interativo (a senha nunca vai em argumento, variável ou log) e
  recusa se já existir qualquer administrador. É um procedimento do operador, separado de qualquer endpoint público.
- `print-rbac-matrix`: imprime a matriz de permissões por papel (Markdown), gerada do código que a API aplica.
- `print-openapi`: imprime o OpenAPI da API (JSON), gerado do código; `docs/api/openapi.json` guarda a cópia versionada.
"""

from __future__ import annotations

import argparse
import getpass
import json
import re
import sys
from collections.abc import Callable, Sequence
from datetime import UTC, datetime

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from tcc_api.audit import add_audit
from tcc_api.config import Settings, get_settings
from tcc_api.db import create_db_engine, create_session_factory
from tcc_api.models import AuditOutcome, Role, User
from tcc_api.security.passwords import PasswordHasher, password_policy_problems
from tcc_api.security.rbac import ROLE_PERMISSIONS, Permission

USERNAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")
# Número fixo da trava consultiva: duas execuções simultâneas não criam dois administradores.
_BOOTSTRAP_LOCK = 7_101_001


class BootstrapError(Exception):
    """Pedido recusado; a mensagem é segura para mostrar ao operador."""


def bootstrap_admin(
    db: Session, *, username: str, display_name: str, password: str, hasher: PasswordHasher, now: datetime
) -> User:
    username = username.strip().lower()
    if not USERNAME_PATTERN.match(username):
        raise BootstrapError("Nome de usuário inválido: use 3 a 64 caracteres (a-z, 0-9, '.', '_' ou '-').")
    if not display_name.strip() or len(display_name) > 120:
        raise BootstrapError("Informe o nome de exibição (até 120 caracteres).")
    problems = password_policy_problems(password, username)
    if problems:
        raise BootstrapError(problems[0])

    db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": _BOOTSTRAP_LOCK})
    if db.scalar(select(User.id).where(User.role == Role.ADMIN).limit(1)) is not None:
        raise BootstrapError("A inicialização já foi concluída: existe um administrador. Nada foi alterado.")

    user = User(
        username=username,
        display_name=display_name.strip(),
        role=Role.ADMIN,
        password_hash=hasher.hash(password),
        must_change_password=False,
        is_active=True,
        password_changed_at=now,
    )
    db.add(user)
    db.flush()
    add_audit(
        db,
        None,
        event_type="bootstrap.admin_created",
        outcome=AuditOutcome.SUCCESS,
        target_type="user",
        target_id=str(user.id),
    )
    db.commit()
    return user


def rbac_matrix_markdown() -> str:
    """Tabela de permissões por papel, gerada de `ROLE_PERMISSIONS` (a documentação cola esta saída)."""
    roles = [Role.ADMIN, Role.MANAGER, Role.EMPLOYEE]
    lines = ["| Permissão | Administrador | Gerente | Funcionário |", "|---|---|---|---|"]
    for permission in Permission:
        marks = ["✔" if permission in ROLE_PERMISSIONS[role] else "—" for role in roles]
        lines.append(f"| `{permission.value}` | {' | '.join(marks)} |")
    return "\n".join(lines)


def openapi_json() -> str:
    """OpenAPI da API, com chaves ordenadas para a cópia versionada só mudar quando a API mudar."""
    from tcc_api.main import create_app  # só este comando precisa carregar a aplicação inteira (rotas, web3)

    settings = Settings(
        environment="test",
        database_url="postgresql+psycopg://openapi:openapi@127.0.0.1:1/openapi",
        rpc_url="http://127.0.0.1:1",
        energy_registry_address="0x5FbDB2315678afecb367f032d93F642f64180aa3",
    )
    return json.dumps(create_app(settings).openapi(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def _bootstrap_command(args: argparse.Namespace, ask_password: Callable[[str], str]) -> int:
    settings = get_settings()
    password = ask_password("Senha do administrador: ")
    if ask_password("Repita a senha: ") != password:
        print("As senhas não conferem. Nada foi alterado.", file=sys.stderr)
        return 2
    hasher = PasswordHasher(
        time_cost=settings.argon2_time_cost,
        memory_kib=settings.argon2_memory_kib,
        parallelism=settings.argon2_parallelism,
    )
    engine = create_db_engine(settings.database_url.get_secret_value())
    try:
        with create_session_factory(engine)() as db:
            user = bootstrap_admin(
                db,
                username=args.username,
                display_name=args.display_name,
                password=password,
                hasher=hasher,
                now=datetime.now(UTC),
            )
    except BootstrapError as error:
        print(str(error), file=sys.stderr)
        return 1
    finally:
        engine.dispose()
    print(f"Administrador criado: {user.username}")
    return 0


def main(argv: Sequence[str] | None = None, *, ask_password: Callable[[str], str] = getpass.getpass) -> int:
    parser = argparse.ArgumentParser(prog="python -m tcc_api.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    bootstrap = commands.add_parser("bootstrap-admin", help="cria o primeiro administrador (interativo)")
    bootstrap.add_argument("--username", required=True)
    bootstrap.add_argument("--display-name", default="Administrador")
    commands.add_parser("print-rbac-matrix", help="imprime a matriz de permissões por papel")
    commands.add_parser("print-openapi", help="imprime o OpenAPI da API (JSON)")
    args = parser.parse_args(argv)
    if args.command == "print-rbac-matrix":
        print(rbac_matrix_markdown())
        return 0
    if args.command == "print-openapi":
        print(openapi_json(), end="")
        return 0
    if args.command == "bootstrap-admin":
        if not sys.stdin.isatty() and ask_password is getpass.getpass:
            print(
                "Este comando precisa de um terminal interativo (use `docker compose run --rm -it`).", file=sys.stderr
            )
            return 2
        return _bootstrap_command(args, ask_password)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
