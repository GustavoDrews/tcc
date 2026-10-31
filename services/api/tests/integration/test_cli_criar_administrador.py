"""Bootstrap do primeiro administrador: uma vez só, sem eco da senha, sem corrida."""

from __future__ import annotations

import threading

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from tcc_api import cli
from tcc_api.cli import ErroInicializacao, criar_administrador
from tcc_api.config import get_configuracao
from tcc_api.modelos import Perfil
from tcc_api.security.senhas import HasherSenha
from tests.integration.auxiliares import executar, linhas
from tests.integration.conftest import ENDERECO_REGISTRO, Banco

SENHA = "senha-do-primeiro-admin-1"


@pytest.fixture
def hasher() -> HasherSenha:
    return HasherSenha(custo_tempo=1, memoria_kib=8, paralelismo=1)


def _sessao(banco: Banco) -> Session:
    return Session(create_engine(banco.url_app))  # o papel de aplicação, como em produção


def _criar_administrador(
    banco: Banco, hasher: HasherSenha, nome_usuario: str = "root.admin", senha: str = SENHA
) -> None:
    from datetime import UTC, datetime

    with _sessao(banco) as db:
        criar_administrador(
            db,
            nome_usuario=nome_usuario,
            nome_exibicao="Administrador",
            senha=senha,
            hasher=hasher,
            agora=datetime.now(UTC),
        )


def test_primeiro_administrador_e_criado_e_a_segunda_tentativa_recusada(banco: Banco, hasher: HasherSenha) -> None:
    _criar_administrador(banco, hasher)
    gravado = linhas(banco, "SELECT usuario, perfil, precisa_trocar_senha, hash_senha FROM usuarios")
    assert len(gravado) == 1
    assert (gravado[0].usuario, gravado[0].perfil, gravado[0].precisa_trocar_senha) == (
        "root.admin",
        "administrador",
        False,
    )
    assert gravado[0].hash_senha.startswith("$argon2id$")
    assert SENHA not in gravado[0].hash_senha

    with pytest.raises(ErroInicializacao, match="já foi concluída"):
        _criar_administrador(banco, hasher, nome_usuario="outro.admin")
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios")[0].n == 1


def test_administrador_desativado_ainda_impede_nova_criacao(
    banco: Banco, hasher: HasherSenha, novo_usuario: object
) -> None:
    novo_usuario(perfil=Perfil.ADMINISTRADOR, ativo=False)  # type: ignore[operator]
    with pytest.raises(ErroInicializacao, match="já foi concluída"):
        _criar_administrador(banco, hasher)


def test_usuario_que_nao_e_administrador_nao_conta_como_inicializado(
    banco: Banco, hasher: HasherSenha, novo_usuario: object
) -> None:
    novo_usuario(perfil=Perfil.FUNCIONARIO)  # type: ignore[operator]
    _criar_administrador(banco, hasher)
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios WHERE perfil = 'administrador'")[0].n == 1


@pytest.mark.parametrize(
    ("nome_usuario", "senha", "mensagem"),
    [
        ("A", SENHA, "Nome de usuário inválido"),
        ("com espaço", SENHA, "Nome de usuário inválido"),
        ("root.admin", "curta", "pelo menos 12"),
        ("root.admin", "root.admin-tem-o-nome", "nome de usuário"),
    ],
)
def test_entrada_invalida_nao_cria_nada(
    banco: Banco, hasher: HasherSenha, nome_usuario: str, senha: str, mensagem: str
) -> None:
    with pytest.raises(ErroInicializacao, match=mensagem):
        _criar_administrador(banco, hasher, nome_usuario=nome_usuario, senha=senha)
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios")[0].n == 0


def test_duas_criacoes_simultaneas_geram_um_so_administrador(banco: Banco, hasher: HasherSenha) -> None:
    outcomes: list[str] = []

    def tentativa(name: str) -> None:
        try:
            _criar_administrador(banco, hasher, nome_usuario=name)
            outcomes.append("ok")
        except ErroInicializacao:
            outcomes.append("refused")

    threads = [threading.Thread(target=tentativa, args=(f"admin.{index}",)) for index in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(outcomes) == ["ok", "refused", "refused", "refused"]
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios WHERE perfil = 'administrador'")[0].n == 1


def test_criacao_e_auditada_sem_a_senha(banco: Banco, hasher: HasherSenha) -> None:
    _criar_administrador(banco, hasher)
    eventos = linhas(banco, "SELECT tipo_evento, resultado, detalhes, tipo_alvo FROM eventos_auditoria")
    assert [(evento.tipo_evento, evento.resultado, evento.tipo_alvo) for evento in eventos] == [
        ("inicializacao.administrador_criado", "sucesso", "usuario")
    ]
    assert SENHA not in str(eventos[0].detalhes)


def _cli_environment(monkeypatch: pytest.MonkeyPatch, banco: Banco) -> None:
    monkeypatch.setenv("API_AMBIENTE", "teste")
    monkeypatch.setenv("API_URL_BANCO", banco.url_app)
    monkeypatch.setenv("API_URL_RPC", "http://127.0.0.1:1")
    monkeypatch.setenv("API_ENDERECO_REGISTRO_ENERGIA", ENDERECO_REGISTRO)
    monkeypatch.setenv("API_ARGON2_CUSTO_TEMPO", "1")
    monkeypatch.setenv("API_ARGON2_MEMORIA_KIB", "8")
    monkeypatch.setenv("API_ARGON2_PARALELISMO", "1")
    get_configuracao.cache_clear()


def test_comando_nunca_imprime_a_senha(
    banco: Banco, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _cli_environment(monkeypatch, banco)
    answers = iter([SENHA, SENHA])
    assert cli.main(["criar-administrador", "--usuario", "root.admin"], pedir_senha=lambda _prompt: next(answers)) == 0
    captured = capsys.readouterr()
    assert "Administrador criado: root.admin" in captured.out
    assert SENHA not in captured.out + captured.err
    get_configuracao.cache_clear()


def test_confirmacao_divergente_nao_cria_nada(
    banco: Banco, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _cli_environment(monkeypatch, banco)
    answers = iter([SENHA, SENHA + "x"])
    assert cli.main(["criar-administrador", "--usuario", "root.admin"], pedir_senha=lambda _prompt: next(answers)) == 2
    assert SENHA not in capsys.readouterr().err
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios")[0].n == 0
    get_configuracao.cache_clear()


def test_comando_nao_roda_sem_terminal(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert cli.main(["criar-administrador", "--usuario", "root.admin"]) == 2
    assert "terminal interativo" in capsys.readouterr().err


def test_segunda_execucao_do_comando_sai_com_erro(
    banco: Banco, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], hasher: HasherSenha
) -> None:
    _criar_administrador(banco, hasher)
    _cli_environment(monkeypatch, banco)
    answers = iter([SENHA, SENHA])
    assert cli.main(["criar-administrador", "--usuario", "outro.admin"], pedir_senha=lambda _prompt: next(answers)) == 1
    assert "já foi concluída" in capsys.readouterr().err
    executar(banco, "SELECT 1")
    get_configuracao.cache_clear()
