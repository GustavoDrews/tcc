"""IP do cliente atrás de proxies e conferência exata de Origin."""

from __future__ import annotations

import pytest
from starlette.requests import Request

from tcc_api.config import Configuracao
from tcc_api.erros import ErroApi
from tcc_api.security.requisicao import exigir_origem, ip_cliente

ORIGEM = "https://distribuidora.exemplo.test"


def _requisicao(metodo: str = "POST", headers: dict[str, str] | None = None, par: str = "10.0.0.9") -> Request:
    scope = {
        "type": "http",
        "method": metodo,
        "path": "/api/v1/x",
        "query_string": b"",
        "scheme": "https",
        "server": ("testserver", 443),
        "client": (par, 5000),
        "headers": [(chave.lower().encode(), value.encode()) for chave, value in (headers or {}).items()],
    }
    return Request(scope)


def _configuracao() -> Configuracao:
    return Configuracao(
        _env_file=None,
        ambiente="teste",
        url_banco="postgresql+psycopg://app@db/tcc",  # type: ignore[arg-type]
        url_rpc="http://rpc:8080",
        endereco_registro_energia="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        origens_permitidas=ORIGEM,
    )


def test_sem_proxy_confiavel_vale_o_socket() -> None:
    requisicao = _requisicao(headers={"x-forwarded-for": "1.2.3.4"})
    assert ip_cliente(requisicao, 0) == "10.0.0.9"


def test_vale_a_entrada_do_nosso_proxy_e_a_esquerda_e_ignorada() -> None:
    requisicao = _requisicao(headers={"x-forwarded-for": "6.6.6.6, 203.0.113.7"})  # 6.6.6.6 foi escrito pelo cliente
    assert ip_cliente(requisicao, 1) == "203.0.113.7"


def test_dois_saltos_confiaveis_pegam_a_segunda_entrada_da_direita() -> None:
    requisicao = _requisicao(headers={"x-forwarded-for": "198.51.100.4, 172.18.0.5"})
    assert ip_cliente(requisicao, 2) == "198.51.100.4"


def test_forwarded_ausente_ou_curto_usa_o_par() -> None:
    assert ip_cliente(_requisicao(), 1) == "10.0.0.9"
    assert ip_cliente(_requisicao(headers={"x-forwarded-for": "203.0.113.7"}), 2) == "10.0.0.9"


def test_entrada_forwarded_malformada_nao_e_confiavel() -> None:
    assert ip_cliente(_requisicao(headers={"x-forwarded-for": "lixo, nao-e-ip"}), 1) == "10.0.0.9"


@pytest.mark.parametrize("metodo", ["GET", "HEAD", "OPTIONS"])
def test_metodos_seguros_nao_conferem_origem(metodo: str) -> None:
    exigir_origem(_requisicao(metodo=metodo), _configuracao())


def test_origem_igual_e_aceita() -> None:
    exigir_origem(_requisicao(headers={"origin": ORIGEM}), _configuracao())
    exigir_origem(_requisicao(headers={"origin": ORIGEM + "/", "sec-fetch-site": "same-origin"}), _configuracao())


@pytest.mark.parametrize("metodo", ["POST", "PUT", "PATCH", "DELETE"])
def test_origem_ausente_e_recusada_nas_escritas(metodo: str) -> None:
    with pytest.raises(ErroApi) as erro:
        exigir_origem(_requisicao(metodo=metodo), _configuracao())
    assert erro.value.code == "origem_obrigatoria"


@pytest.mark.parametrize(
    "origem",
    [
        "https://navegador_teste.exemplo.test",
        "http://distribuidora.exemplo.test",
        "https://distribuidora.exemplo.test:8443",
    ],
)
def test_outra_origem_e_recusada_mesmo_de_host_irmao(origem: str) -> None:
    with pytest.raises(ErroApi) as erro:
        exigir_origem(_requisicao(headers={"origin": origem}), _configuracao())
    assert erro.value.code == "origem_nao_permitida"


@pytest.mark.parametrize("site", ["cross-site", "same-site"])
def test_fetch_metadata_de_outro_site_e_recusado(site: str) -> None:
    with pytest.raises(ErroApi) as erro:
        exigir_origem(_requisicao(headers={"origin": ORIGEM, "sec-fetch-site": site}), _configuracao())
    assert erro.value.code == "origem_nao_permitida"
