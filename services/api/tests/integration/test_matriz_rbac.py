"""Matriz de acesso aplicada na API: cada rota privada contra {anônimo, administrador, gerente, funcionário}.

A tabela abaixo é a fonte do teste e lista todas as rotas (um teste confere). Rota nova entra aqui com a permissão
que a protege; o resultado esperado sai de `PERMISSOES_POR_PERFIL`, nunca de uma lista paralela.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from tcc_api.main import ROTEADORES
from tcc_api.modelos import Perfil
from tcc_api.security.rbac import Permissao, permissoes_de
from tests.integration.auxiliares import cabecalhos_csrf, entrar, linhas, novo_navegador
from tests.integration.conftest import Account, Banco

NovoUsuario = Callable[..., Account]

# (método, caminho, permissão que protege | None = basta estar autenticado | tupla = qualquer uma delas)
# `{uuid}` e `{int}` indicam o tipo do parâmetro de caminho, para o pedido passar da validação quando autorizado.
P = Permissao
ROTAS: list[tuple[str, str, Permissao | tuple[Permissao, ...] | None]] = [
    ("POST", "/api/v1/autenticacao/sair", None),
    ("GET", "/api/v1/autenticacao/eu", None),
    ("POST", "/api/v1/autenticacao/trocar-senha", None),
    ("GET", "/api/v1/blockchain/estado", None),
    ("GET", "/api/v1/usuarios", P.USUARIOS_GERENCIAR),
    ("POST", "/api/v1/usuarios", P.USUARIOS_GERENCIAR),
    ("GET", "/api/v1/usuarios/{uuid}", P.USUARIOS_GERENCIAR),
    ("PATCH", "/api/v1/usuarios/{uuid}", P.USUARIOS_GERENCIAR),
    ("POST", "/api/v1/usuarios/{uuid}/desativar", P.USUARIOS_GERENCIAR),
    ("POST", "/api/v1/usuarios/{uuid}/reativar", P.USUARIOS_GERENCIAR),
    ("POST", "/api/v1/usuarios/{uuid}/redefinir-senha", P.USUARIOS_GERENCIAR),
    ("GET", "/api/v1/usuarios/{uuid}/sessoes", P.USUARIOS_GERENCIAR),
    ("DELETE", "/api/v1/usuarios/{uuid}/sessoes", P.USUARIOS_GERENCIAR),
    ("DELETE", "/api/v1/sessoes/{uuid}", P.USUARIOS_GERENCIAR),
    ("GET", "/api/v1/eventos-auditoria", P.AUDITORIA_LER),
    ("GET", "/api/v1/carteiras", P.CARTEIRAS_GERENCIAR),
    ("POST", "/api/v1/carteiras", P.CARTEIRAS_GERENCIAR),
    ("POST", "/api/v1/governanca/transacoes", P.GOVERNANCA_CONFIRMAR),
    ("GET", "/api/v1/operacoes", (P.OPERACOES_LER_TODAS, P.OPERACOES_LER_PROPRIAS)),
    ("GET", "/api/v1/operacoes/{uuid}", (P.OPERACOES_LER_TODAS, P.OPERACOES_LER_PROPRIAS)),
    ("POST", "/api/v1/medidores", P.MEDIDORES_REGISTRAR),
    ("PUT", "/api/v1/medidores/{int}/cliente", P.CLIENTE_ASSOCIAR),
    ("PUT", "/api/v1/medidores/{int}/versao-firmware", P.MEDIDORES_DEFINIR_VERSAO_FIRMWARE),
    ("POST", "/api/v1/medidores/{int}/ativar", P.MEDIDORES_DEFINIR_ATIVO),
    ("POST", "/api/v1/medidores/{int}/desativar", P.MEDIDORES_DEFINIR_ATIVO),
    ("POST", "/api/v1/medidores/{int}/violacao/regularizar", P.VIOLACAO_REGULARIZAR),
    ("POST", "/api/v1/medidores/{int}/troca-cliente", P.CLIENTE_TROCAR),
    ("DELETE", "/api/v1/medidores/{int}/troca-cliente", P.CLIENTE_TROCAR),
    ("POST", "/api/v1/medidores/{int}/troca-cliente/aplicar", P.CLIENTE_TROCAR),
    ("POST", "/api/v1/cobrancas", P.COBRANCAS_CRIAR),
    ("POST", "/api/v1/cobrancas/{int}/cancelar", P.COBRANCAS_CANCELAR),
]
ACTORS = [None, Perfil.ADMINISTRADOR, Perfil.GERENTE, Perfil.FUNCIONARIO]


_PATH_KIND = {
    "id_usuario": "uuid",
    "id_sessao": "uuid",
    "id_operacao": "uuid",
    "id_medidor": "int",
    "id_cobranca": "int",
}


def _normalized(caminho: str) -> str:
    return re.sub(r"\{([a-z_]+)\}", lambda match: "{" + _PATH_KIND[match.group(1)] + "}", caminho)


def test_tabela_lista_toda_rota_privada() -> None:
    declared = {(metodo, caminho) for metodo, caminho, _ in ROTAS}
    actual = {
        (metodo, _normalized(route.path))
        for router in ROTEADORES
        for route in router.routes
        if isinstance(route, APIRoute)
        and route.path.startswith("/api/")
        and route.path != "/api/v1/autenticacao/entrar"
        for metodo in route.methods
    }
    assert declared == actual


def _send(navegador: TestClient, metodo: str, caminho: str, headers: dict[str, str]) -> int:
    url = caminho.replace("{uuid}", str(uuid.uuid4())).replace("{int}", "1")
    corpo = {} if metodo in {"POST", "PATCH", "PUT"} else None
    resposta = navegador.request(metodo, url, json=corpo, headers=headers)
    return resposta.status_code


def _allowed(perfil: Perfil, permissao: Permissao | tuple[Permissao, ...] | None) -> bool:
    if permissao is None:
        return True
    needed = permissao if isinstance(permissao, tuple) else (permissao,)
    return any(item in permissoes_de(perfil) for item in needed)


@pytest.mark.parametrize(("metodo", "caminho", "permissao"), ROTAS, ids=[f"{m} {p}" for m, p, _ in ROTAS])
@pytest.mark.parametrize("perfil", ACTORS, ids=lambda perfil: perfil.value if perfil else "anonimo")
def test_acesso_segue_a_matriz_de_permissoes(
    navegador_teste: TestClient,
    novo_usuario: NovoUsuario,
    metodo: str,
    caminho: str,
    permissao: Permissao | tuple[Permissao, ...] | None,
    perfil: Perfil | None,
) -> None:
    navegador = novo_navegador(navegador_teste)
    headers: dict[str, str] = {}
    if perfil is not None:
        headers = cabecalhos_csrf(entrar(navegador, novo_usuario(perfil=perfil)))

    status = _send(navegador, metodo, caminho, headers)

    if perfil is None:
        assert status == 401
    elif not _allowed(perfil, permissao):
        assert status == 403
    else:
        assert status not in {401, 403}, f"{perfil.value} deveria passar da autorização em {metodo} {caminho}"


@pytest.mark.parametrize(
    ("metodo", "caminho", "permissao"), [r for r in ROTAS if r[2] is not None], ids=lambda v: str(v)
)
def test_troca_de_senha_pendente_bloqueia_toda_rota_com_permissao(
    navegador_teste: TestClient,
    novo_usuario: NovoUsuario,
    metodo: str,
    caminho: str,
    permissao: Permissao | tuple[Permissao, ...] | None,
) -> None:
    administrador = novo_usuario(perfil=Perfil.ADMINISTRADOR, precisa_trocar_senha=True)
    navegador = novo_navegador(navegador_teste)
    headers = cabecalhos_csrf(entrar(navegador, administrador))
    url = caminho.replace("{uuid}", str(uuid.uuid4())).replace("{int}", "1")
    resposta = navegador.request(metodo, url, json={} if metodo in {"POST", "PATCH", "PUT"} else None, headers=headers)
    assert resposta.status_code == 403
    assert resposta.json()["erro"]["codigo"] == "troca_senha_obrigatoria"


def test_chamada_sem_permissao_nunca_chega_ao_handler(
    navegador_teste: TestClient, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    funcionario = novo_usuario(perfil=Perfil.FUNCIONARIO)
    navegador = novo_navegador(navegador_teste)
    headers = cabecalhos_csrf(entrar(navegador, funcionario))
    for metodo, caminho, permissao in ROTAS:
        if permissao is not None:
            _send(navegador, metodo, caminho, headers)
    assert linhas(banco, "SELECT count(*) AS n FROM usuarios")[0].n == 1
    negado = linhas(banco, "SELECT count(*) AS n FROM eventos_auditoria WHERE tipo_evento = 'autorizacao.negada'")[0].n
    assert negado == sum(1 for _, _, permissao in ROTAS if not _allowed(Perfil.FUNCIONARIO, permissao))
