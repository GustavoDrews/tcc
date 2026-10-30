from __future__ import annotations

import os

import pytest


@pytest.fixture(autouse=True)
def _clean_api_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nenhuma variável API_* do ambiente do desenvolvedor pode mudar o resultado de um teste unitário."""
    for name in [key for key in os.environ if key.startswith("API_")]:
        monkeypatch.delenv(name)
