"""IP do cliente atrás de proxies e conferência exata de Origin."""

from __future__ import annotations

import pytest
from starlette.requests import Request

from tcc_api.config import Settings
from tcc_api.errors import AppError
from tcc_api.security.request import client_ip, enforce_origin

ORIGIN = "https://distribuidora.exemplo.test"


def _request(method: str = "POST", headers: dict[str, str] | None = None, peer: str = "10.0.0.9") -> Request:
    scope = {
        "type": "http",
        "method": method,
        "path": "/api/v1/x",
        "query_string": b"",
        "scheme": "https",
        "server": ("testserver", 443),
        "client": (peer, 5000),
        "headers": [(key.lower().encode(), value.encode()) for key, value in (headers or {}).items()],
    }
    return Request(scope)


def _settings() -> Settings:
    return Settings(
        _env_file=None,
        environment="test",
        database_url="postgresql+psycopg://app@db/tcc",  # type: ignore[arg-type]
        rpc_url="http://rpc:8080",
        energy_registry_address="0x5FbDB2315678afecb367f032d93F642f64180aa3",
        allowed_origins=ORIGIN,
    )


def test_without_a_trusted_proxy_the_socket_peer_wins() -> None:
    request = _request(headers={"x-forwarded-for": "1.2.3.4"})
    assert client_ip(request, 0) == "10.0.0.9"


def test_the_entry_appended_by_our_proxy_is_used_and_the_left_side_is_ignored() -> None:
    request = _request(headers={"x-forwarded-for": "6.6.6.6, 203.0.113.7"})  # 6.6.6.6 foi escrito pelo cliente
    assert client_ip(request, 1) == "203.0.113.7"


def test_two_trusted_hops_pick_the_second_entry_from_the_right() -> None:
    request = _request(headers={"x-forwarded-for": "198.51.100.4, 172.18.0.5"})
    assert client_ip(request, 2) == "198.51.100.4"


def test_missing_or_short_forwarded_header_falls_back_to_the_peer() -> None:
    assert client_ip(_request(), 1) == "10.0.0.9"
    assert client_ip(_request(headers={"x-forwarded-for": "203.0.113.7"}), 2) == "10.0.0.9"


def test_a_malformed_forwarded_entry_is_not_trusted() -> None:
    assert client_ip(_request(headers={"x-forwarded-for": "lixo, nao-e-ip"}), 1) == "10.0.0.9"


@pytest.mark.parametrize("method", ["GET", "HEAD", "OPTIONS"])
def test_safe_methods_skip_the_origin_check(method: str) -> None:
    enforce_origin(_request(method=method), _settings())


def test_a_matching_origin_is_accepted() -> None:
    enforce_origin(_request(headers={"origin": ORIGIN}), _settings())
    enforce_origin(_request(headers={"origin": ORIGIN + "/", "sec-fetch-site": "same-origin"}), _settings())


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_missing_origin_is_refused_on_writes(method: str) -> None:
    with pytest.raises(AppError) as error:
        enforce_origin(_request(method=method), _settings())
    assert error.value.code == "origin_required"


@pytest.mark.parametrize(
    "origin",
    ["https://client.exemplo.test", "http://distribuidora.exemplo.test", "https://distribuidora.exemplo.test:8443"],
)
def test_a_different_origin_is_refused_even_from_a_sibling_host(origin: str) -> None:
    with pytest.raises(AppError) as error:
        enforce_origin(_request(headers={"origin": origin}), _settings())
    assert error.value.code == "origin_not_allowed"


@pytest.mark.parametrize("site", ["cross-site", "same-site"])
def test_fetch_metadata_from_another_site_is_refused(site: str) -> None:
    with pytest.raises(AppError) as error:
        enforce_origin(_request(headers={"origin": ORIGIN, "sec-fetch-site": site}), _settings())
    assert error.value.code == "origin_not_allowed"
