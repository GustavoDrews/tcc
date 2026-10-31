"""Verificador de transações de governança, com um nó de mentira: cada recusa tem o seu motivo."""

from __future__ import annotations

from typing import Any

import pytest

from tcc_api.chain.evidencia import ErroEvidencia, verificar_transacao_governanca
from tcc_api.modelos import TipoOperacao

REGISTRO = "0x5FbDB2315678afecb367f032d93F642f64180aa3"
OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
OPERADOR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
HASH = "0x" + "ab" * 32


class _Funcao:
    def __init__(self, name: str) -> None:
        self.fn_name = name


class _Contrato:
    def __init__(self, name: str | None, argumentos: dict[str, Any], *, broken: bool = False) -> None:
        self._decoded = (_Funcao(name or ""), argumentos)
        self._broken = broken

    def decode_function_input(self, data: Any) -> Any:
        if self._broken:
            raise ValueError("entrada desconhecida")
        return self._decoded


class _Chain:
    endereco = REGISTRO

    def __init__(self, **partes: Any) -> None:
        self._tx = partes.get("tx", {"to": REGISTRO, "from": OWNER, "input": "0x"})
        self._receipt = partes.get("recibo", {"status": 1, "blockNumber": 7})
        self._owner = partes.get("owner", OWNER)
        self._events = partes.get("eventos", {})
        self.contract = partes.get("contract", _Contrato("autorizarOperador", {"operador": OPERADOR}))

    def transacao(self, _hash: str) -> Any:
        return self._tx

    def recibo(self, _hash: str) -> Any:
        return self._receipt

    def owner(self) -> str:
        return self._owner

    def eventos(self, _receipt: Any, name: str) -> list[dict[str, Any]]:
        return self._events.get(name, [])


def _verificar(**partes: Any) -> Any:
    return verificar_transacao_governanca(_Chain(**partes), HASH)  # type: ignore[arg-type]


def test_autorizar_operador_e_aceito_com_o_evento() -> None:
    evidencia = _verificar(
        eventos={"OperadorAutorizado": [{"operador": OPERADOR.lower()}]}
    )  # caixa diferente: mesmo endereço
    assert evidencia.tipo == TipoOperacao.AUTORIZAR_OPERADOR
    assert evidencia.parametros == {"endereco": OPERADOR}
    assert (evidencia.numero_bloco, evidencia.assinante) == (7, OWNER)


def test_revogar_operador_e_definir_tarifa_sao_aceitos() -> None:
    revoke = _verificar(
        contract=_Contrato("revogarOperador", {"operador": OPERADOR}),
        eventos={"OperadorRevogado": [{"operador": OPERADOR}]},
    )
    assert revoke.tipo == TipoOperacao.REVOGAR_OPERADOR
    tarifa = _verificar(
        contract=_Contrato("setTarifa", {"weiPorWh": 2 * 10**12}),
        eventos={"TarifaAtualizada": [{"weiPorWh": 2 * 10**12}]},
    )
    assert tarifa.tipo == TipoOperacao.SET_TARIFA
    assert tarifa.parametros == {"weiPorWh": str(2 * 10**12)}


@pytest.mark.parametrize(
    ("partes", "code"),
    [
        ({"tx": None}, "transacao_nao_confirmada"),
        ({"recibo": None}, "transacao_nao_confirmada"),
        ({"recibo": {"status": 0, "blockNumber": 1}}, "transacao_falhou"),
        ({"tx": {"to": None, "from": OWNER, "input": "0x"}}, "transacao_nao_suportada"),
        ({"tx": {"to": OPERADOR, "from": OWNER, "input": "0x"}}, "transacao_nao_suportada"),
        ({"tx": {"to": REGISTRO, "from": OPERADOR, "input": "0x"}}, "transacao_nao_e_do_owner"),
        ({"contrato": _Contrato(None, {}, broken=True)}, "transacao_nao_suportada"),
        ({"contrato": _Contrato("registrarMedidor", {})}, "transacao_nao_suportada"),
        ({"contrato": _Contrato("pause", {})}, "transacao_nao_suportada"),
        ({"eventos": {}}, "transacao_nao_suportada"),  # função certa, mas o efeito não aparece nos eventos
        (
            {"eventos": {"OperadorAutorizado": [{"operador": "0x" + "11" * 20}]}},
            "transacao_nao_suportada",
        ),  # outro endereço
    ],
)
def test_toda_recusa_tem_motivo_proprio(partes: dict[str, Any], code: str) -> None:
    with pytest.raises(ErroEvidencia) as erro:
        _verificar(**partes)
    assert erro.value.code == code
