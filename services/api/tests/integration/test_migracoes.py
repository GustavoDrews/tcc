"""Migração inicial: esquema, ida e volta, ausência de divergência com os modelos, trilha append-only e privilégios."""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError, ProgrammingError

from tests.integration.conftest import PAPEL_APP, Banco
from tests.suporte import rodar_alembic

TABLES = {"usuarios", "sessoes", "carteiras", "operacoes_chain", "eventos_auditoria", "tentativas_limitadas"}


def _tables(url: str) -> set[str]:
    engine = create_engine(url)
    with engine.connect() as conexao:
        linhas = conexao.execute(
            text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
        ).scalars()
        nomes = set(linhas) - {"alembic_version"}
    engine.dispose()
    return nomes


def test_upgrade_cria_as_seis_tabelas(banco: Banco) -> None:
    assert _tables(banco.url_admin) == TABLES


def test_modelos_e_migracao_nao_divergem(banco: Banco) -> None:
    # `alembic check` falha se os modelos divergirem do que a migração criou.
    rodar_alembic("check", url_admin=banco.url_admin, papel_app=PAPEL_APP)


def test_downgrade_e_upgrade_de_ida_e_volta(banco: Banco) -> None:
    rodar_alembic("downgrade", "base", url_admin=banco.url_admin, papel_app=PAPEL_APP)
    assert _tables(banco.url_admin) == set()
    rodar_alembic("upgrade", "head", url_admin=banco.url_admin, papel_app=PAPEL_APP)
    assert _tables(banco.url_admin) == TABLES


def test_upgrade_exige_o_papel_de_aplicacao(banco: Banco) -> None:
    rodar_alembic("downgrade", "base", url_admin=banco.url_admin, papel_app=PAPEL_APP)
    with pytest.raises(RuntimeError, match="não existe"):
        rodar_alembic("upgrade", "head", url_admin=banco.url_admin, papel_app="papel_inexistente")


@pytest.mark.parametrize(
    "consulta",
    [
        "UPDATE eventos_auditoria SET tipo_evento = 'x'",
        "DELETE FROM eventos_auditoria",
        "TRUNCATE eventos_auditoria",
    ],
)
def test_eventos_de_auditoria_sao_append_only_ate_para_o_dono(banco: Banco, consulta: str) -> None:
    engine = create_engine(banco.url_admin)
    with engine.begin() as conexao:
        conexao.execute(text("INSERT INTO eventos_auditoria (tipo_evento, resultado) VALUES ('teste', 'sucesso')"))
    with pytest.raises(DBAPIError, match="append-only"), engine.begin() as conexao:
        conexao.execute(text(consulta))
    engine.dispose()


def test_papel_de_aplicacao_nao_reescreve_nem_apaga_nada(banco: Banco) -> None:
    engine = create_engine(banco.url_app)
    with engine.begin() as conexao:
        conexao.execute(text("INSERT INTO eventos_auditoria (tipo_evento, resultado) VALUES ('teste', 'sucesso')"))
        assert conexao.execute(text("SELECT count(*) FROM eventos_auditoria")).scalar_one() == 1
    for consulta in (
        "UPDATE eventos_auditoria SET tipo_evento = 'x'",
        "DELETE FROM eventos_auditoria",
        "TRUNCATE eventos_auditoria",
        "DROP TABLE eventos_auditoria",
        "ALTER TABLE eventos_auditoria DISABLE TRIGGER USER",
        "DELETE FROM usuarios",
        "DELETE FROM operacoes_chain",
    ):
        with pytest.raises(ProgrammingError, match=r"permission denied|must be owner"), engine.begin() as conexao:
            conexao.execute(text(consulta))
    engine.dispose()


def test_papel_de_aplicacao_nao_e_privilegiado(banco: Banco) -> None:
    engine = create_engine(banco.url_app)
    with engine.connect() as conexao:
        flags = conexao.execute(
            text("SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user")
        ).one()
    engine.dispose()
    assert tuple(flags) == (False, False, False)


@pytest.mark.parametrize(
    "consulta",
    [
        # nome de usuário em maiúsculas ou curto demais
        "INSERT INTO usuarios (usuario, nome_exibicao, perfil, hash_senha) "
        "VALUES ('Administrador', 'x', 'administrador', 'h')",
        "INSERT INTO usuarios (usuario, nome_exibicao, perfil, hash_senha) VALUES ('ab', 'x', 'administrador', 'h')",
        # papel inexistente
        "INSERT INTO usuarios (usuario, nome_exibicao, perfil, hash_senha) VALUES ('alice', 'x', 'root', 'h')",
        # desativado sem data de desativação
        "INSERT INTO usuarios (usuario, nome_exibicao, perfil, hash_senha, ativo) "
        "VALUES ('alice', 'x', 'administrador', 'h', false)",
        # endereço de carteira inválido
        "INSERT INTO carteiras (endereco, rotulo, criado_por) SELECT '0x123', 'x', id FROM usuarios",
    ],
)
def test_restricoes_recusam_linhas_invalidas(banco: Banco, consulta: str) -> None:
    engine = create_engine(banco.url_admin)
    with engine.begin() as conexao:
        conexao.execute(
            text(
                "INSERT INTO usuarios (usuario, nome_exibicao, perfil, hash_senha) "
                "VALUES ('base', 'Base', 'administrador', 'h')"
            )
        )
    with pytest.raises(DBAPIError), engine.begin() as conexao:
        conexao.execute(text(consulta))
    engine.dispose()


def test_operacao_enviada_exige_hash(banco: Banco) -> None:
    engine = create_engine(banco.url_admin)
    with engine.begin() as conexao:
        conexao.execute(
            text(
                "INSERT INTO usuarios (usuario, nome_exibicao, perfil, hash_senha) "
                "VALUES ('base', 'Base', 'administrador', 'h')"
            )
        )
    insert = (
        "INSERT INTO operacoes_chain (tipo, estado, solicitado_por, chave_idempotencia, hash_pedido, epoca_chain) "
        "SELECT 'registrar_medidor', :estado, id, :chave, decode(repeat('00', 32), 'hex'), 'epoca' FROM usuarios"
    )
    with engine.begin() as conexao:
        conexao.execute(text(insert), {"estado": "pendente", "chave": "k1"})
    with pytest.raises(DBAPIError, match="hash_transacao_quando_enviada"), engine.begin() as conexao:
        conexao.execute(text(insert), {"estado": "enviada", "chave": "k2"})
    engine.dispose()
