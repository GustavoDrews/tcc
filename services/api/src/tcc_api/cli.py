"""Comandos de operação: `python -m tcc_api.cli <comando>`.

`criar-administrador` cria o primeiro administrador. É interativo (a senha não passa por argumento, variável nem log)
e recusa se já existir administrador; não há endpoint público para isso. `imprimir-matriz-rbac` e `imprimir-openapi`
geram, a partir do código, a matriz de `docs/autenticacao-rbac.md` e o `docs/api/openapi.json`.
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

from tcc_api.auditoria import adicionar_auditoria
from tcc_api.banco import criar_engine_banco, criar_fabrica_sessoes
from tcc_api.config import Configuracao, get_configuracao
from tcc_api.modelos import Perfil, ResultadoAuditoria, Usuario
from tcc_api.security.rbac import PERMISSOES_POR_PERFIL, Permissao
from tcc_api.security.senhas import HasherSenha, problemas_politica_senha

PADRAO_USUARIO = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")
# Número fixo da trava consultiva: duas execuções simultâneas não criam dois administradores.
_TRAVA_INICIALIZACAO = 7_101_001


class ErroInicializacao(Exception):
    """Pedido recusado; a mensagem é segura para mostrar ao operador."""


def criar_administrador(
    db: Session, *, nome_usuario: str, nome_exibicao: str, senha: str, hasher: HasherSenha, agora: datetime
) -> Usuario:
    nome_usuario = nome_usuario.strip().lower()
    if not PADRAO_USUARIO.match(nome_usuario):
        raise ErroInicializacao("Nome de usuário inválido: use 3 a 64 caracteres (a-z, 0-9, '.', '_' ou '-').")
    if not nome_exibicao.strip() or len(nome_exibicao) > 120:
        raise ErroInicializacao("Informe o nome de exibição (até 120 caracteres).")
    problemas = problemas_politica_senha(senha, nome_usuario)
    if problemas:
        raise ErroInicializacao(problemas[0])

    db.execute(text("SELECT pg_advisory_xact_lock(:chave)"), {"chave": _TRAVA_INICIALIZACAO})
    if db.scalar(select(Usuario.id).where(Usuario.perfil == Perfil.ADMINISTRADOR).limit(1)) is not None:
        raise ErroInicializacao("A inicialização já foi concluída: existe um administrador. Nada foi alterado.")

    usuario = Usuario(
        usuario=nome_usuario,
        nome_exibicao=nome_exibicao.strip(),
        perfil=Perfil.ADMINISTRADOR,
        hash_senha=hasher.hash(senha),
        precisa_trocar_senha=False,
        ativo=True,
        senha_alterada_em=agora,
    )
    db.add(usuario)
    db.flush()
    adicionar_auditoria(
        db,
        None,
        tipo_evento="inicializacao.administrador_criado",
        resultado=ResultadoAuditoria.SUCESSO,
        tipo_alvo="usuario",
        id_alvo=str(usuario.id),
    )
    db.commit()
    return usuario


def matriz_rbac_markdown() -> str:
    """Tabela de permissões por papel, gerada de `PERMISSOES_POR_PERFIL` (a documentação cola esta saída)."""
    perfis = [Perfil.ADMINISTRADOR, Perfil.GERENTE, Perfil.FUNCIONARIO]
    linhas = ["| Permissão | Administrador | Gerente | Funcionário |", "|---|---|---|---|"]
    for permissao in Permissao:
        marcas = ["✔" if permissao in PERMISSOES_POR_PERFIL[perfil] else "—" for perfil in perfis]
        linhas.append(f"| `{permissao.value}` | {' | '.join(marcas)} |")
    return "\n".join(linhas)


def openapi_json() -> str:
    """OpenAPI da API, com chaves ordenadas para a cópia versionada só mudar quando a API mudar."""
    from tcc_api.main import criar_app  # só este comando precisa carregar a aplicação inteira (rotas, web3)

    configuracao = Configuracao(
        ambiente="teste",
        url_banco="postgresql+psycopg://openapi:openapi@127.0.0.1:1/openapi",
        url_rpc="http://127.0.0.1:1",
        endereco_registro_energia="0x5FbDB2315678afecb367f032d93F642f64180aa3",
    )
    return json.dumps(criar_app(configuracao).openapi(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def _comando_criar_administrador(argumentos: argparse.Namespace, pedir_senha: Callable[[str], str]) -> int:
    configuracao = get_configuracao()
    senha = pedir_senha("Senha do administrador: ")
    if pedir_senha("Repita a senha: ") != senha:
        print("As senhas não conferem. Nada foi alterado.", file=sys.stderr)
        return 2
    hasher = HasherSenha(
        custo_tempo=configuracao.argon2_custo_tempo,
        memoria_kib=configuracao.argon2_memoria_kib,
        paralelismo=configuracao.argon2_paralelismo,
    )
    engine = criar_engine_banco(configuracao.url_banco.get_secret_value())
    try:
        with criar_fabrica_sessoes(engine)() as db:
            usuario = criar_administrador(
                db,
                nome_usuario=argumentos.usuario,
                nome_exibicao=argumentos.nome_exibicao,
                senha=senha,
                hasher=hasher,
                agora=datetime.now(UTC),
            )
    except ErroInicializacao as erro:
        print(str(erro), file=sys.stderr)
        return 1
    finally:
        engine.dispose()
    print(f"Administrador criado: {usuario.usuario}")
    return 0


def main(argv: Sequence[str] | None = None, *, pedir_senha: Callable[[str], str] = getpass.getpass) -> int:
    parser = argparse.ArgumentParser(prog="python -m tcc_api.cli")
    comandos = parser.add_subparsers(dest="command", required=True)
    criacao = comandos.add_parser("criar-administrador", help="cria o primeiro administrador (interativo)")
    criacao.add_argument("--usuario", required=True)
    criacao.add_argument("--nome-exibicao", default="Administrador")
    comandos.add_parser("imprimir-matriz-rbac", help="imprime a matriz de permissões por papel")
    comandos.add_parser("imprimir-openapi", help="imprime o OpenAPI da API (JSON)")
    argumentos = parser.parse_args(argv)
    if argumentos.command == "imprimir-matriz-rbac":
        print(matriz_rbac_markdown())
        return 0
    if argumentos.command == "imprimir-openapi":
        print(openapi_json(), end="")
        return 0
    if argumentos.command == "criar-administrador":
        if not sys.stdin.isatty() and pedir_senha is getpass.getpass:
            print(
                "Este comando precisa de um terminal interativo (use `docker compose run --rm -it`).", file=sys.stderr
            )
            return 2
        return _comando_criar_administrador(argumentos, pedir_senha)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
