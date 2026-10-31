"""Carteiras de operador e confirmação de transações do owner: o estado vale no contrato, a API só registra."""

from __future__ import annotations

from collections.abc import Callable

from fastapi.testclient import TestClient

from tcc_api.modelos import Perfil
from tests.integration.ambiente_chain import AmbienteChain
from tests.integration.auxiliares import cabecalhos_csrf, entrar, linhas, novo_navegador
from tests.integration.conftest import Account, Banco

NovoUsuario = Callable[..., Account]
WALLETS = "/api/v1/carteiras"
CONFIRM = "/api/v1/governanca/transacoes"


class Administrador:
    def __init__(self, navegador_teste: TestClient, novo_usuario: NovoUsuario) -> None:
        self.navegador = novo_navegador(navegador_teste)
        self.account = novo_usuario(perfil=Perfil.ADMINISTRADOR)
        self.headers = cabecalhos_csrf(entrar(self.navegador, self.account))

    def post(self, path: str, corpo: dict[str, object]) -> object:
        return self.navegador.post(path, json=corpo, headers=self.headers)


def _hash(recibo: object) -> str:
    return "0x" + recibo["transactionHash"].hex().removeprefix("0x")  # type: ignore[index]


def test_carteiras_mostram_a_autorizacao_do_contrato(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador = Administrador(cliente_chain, novo_usuario)
    relayer, outro = ambiente_chain.relayer.address, ambiente_chain.estranho

    criada = administrador.post(WALLETS, {"endereco": relayer.lower(), "rotulo": "  Relayer da API  "})
    assert criada.status_code == 201  # type: ignore[attr-defined]
    assert criada.json() == {  # type: ignore[attr-defined]
        "id": criada.json()["id"],  # type: ignore[attr-defined]
        "endereco": relayer,  # normalizado para EIP-55
        "rotulo": "Relayer da API",
        "criadoPor": str(administrador.account.id),
        "criadoEm": criada.json()["criadoEm"],  # type: ignore[attr-defined]
        "autorizada": True,
        "isRelayer": True,
    }
    assert administrador.post(WALLETS, {"endereco": outro, "rotulo": "Reserva"}).status_code == 201  # type: ignore[attr-defined]

    listados = {item["endereco"]: item for item in administrador.navegador.get(WALLETS).json()}
    assert listados[outro]["autorizada"] is False
    assert listados[outro]["isRelayer"] is False

    # O owner autoriza no contrato (no produto, assinando no navegador): a lista muda sem nenhum registro na API.
    ambiente_chain.transacao_owner(ambiente_chain.contract.functions.autorizarOperador(outro))
    assert {item["endereco"]: item["autorizada"] for item in administrador.navegador.get(WALLETS).json()}[outro] is True
    ambiente_chain.transacao_owner(ambiente_chain.contract.functions.revogarOperador(outro))
    assert {item["endereco"]: item["autorizada"] for item in administrador.navegador.get(WALLETS).json()}[
        outro
    ] is False

    gravado = linhas(banco, "SELECT endereco, rotulo FROM carteiras ORDER BY criado_em")
    assert [linha.rotulo for linha in gravado] == ["Relayer da API", "Reserva"]


def test_cadastro_de_carteira_recusa_duplicata_erro_e_o_owner(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador = Administrador(cliente_chain, novo_usuario)
    endereco = ambiente_chain.estranho
    assert administrador.post(WALLETS, {"endereco": endereco, "rotulo": "Uma"}).status_code == 201  # type: ignore[attr-defined]

    duplicate = administrador.post(WALLETS, {"endereco": endereco.lower(), "rotulo": "Outra"})
    assert (duplicate.status_code, duplicate.json()["erro"]["codigo"]) == (409, "carteira_existente")  # type: ignore[attr-defined]

    owner = administrador.post(WALLETS, {"endereco": ambiente_chain.owner, "rotulo": "Owner"})
    assert (owner.status_code, owner.json()["erro"]["codigo"]) == (422, "owner_implicito")  # type: ignore[attr-defined]

    swapped = endereco[:5] + endereco[5:].swapcase()  # checksum quebrado de propósito
    for corpo in (
        {"endereco": swapped, "rotulo": "x"},
        {"endereco": "0x" + "0" * 40, "rotulo": "x"},
        {"endereco": "não é um endereço", "rotulo": "x"},
        {"endereco": endereco, "rotulo": "   "},
        {"endereco": endereco, "rotulo": "x" * 121},
        {"endereco": endereco, "rotulo": "x", "autorizada": True},
    ):
        assert administrador.post(WALLETS, corpo).status_code == 422, corpo  # type: ignore[attr-defined]
    assert linhas(banco, "SELECT count(*) AS n FROM carteiras")[0].n == 1


def test_confirmar_transacao_do_owner_registra_quem_informou(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador, colleague = Administrador(cliente_chain, novo_usuario), Administrador(cliente_chain, novo_usuario)
    recibo = ambiente_chain.transacao_owner(
        ambiente_chain.contract.functions.autorizarOperador(ambiente_chain.estranho)
    )
    hash_transacao = _hash(recibo)

    primeiro = administrador.post(CONFIRM, {"hashTransacao": hash_transacao})
    assert primeiro.status_code == 201  # type: ignore[attr-defined]
    corpo = primeiro.json()  # type: ignore[attr-defined]
    assert (corpo["tipo"], corpo["estado"]) == ("autorizar_operador", "confirmada")
    assert corpo["parametros"] == {"endereco": ambiente_chain.estranho}
    assert corpo["enderecoAssinante"] == ambiente_chain.owner
    assert corpo["solicitadoPor"] == str(administrador.account.id)
    assert corpo["hashTransacao"] == hash_transacao
    assert corpo["numeroBloco"] == recibo["blockNumber"]

    de_novo = administrador.post(
        CONFIRM, {"hashTransacao": hash_transacao.upper().replace("0X", "0x")}
    )  # caixa diferente: mesma transação
    outro = colleague.post(CONFIRM, {"hashTransacao": hash_transacao})
    assert (de_novo.status_code, outro.status_code) == (200, 200)  # type: ignore[attr-defined]
    assert de_novo.json()["id"] == outro.json()["id"] == corpo["id"]  # type: ignore[attr-defined]
    assert linhas(banco, "SELECT count(*) AS n FROM operacoes_chain")[0].n == 1
    audited = linhas(
        banco, "SELECT id_usuario_ator, detalhes FROM eventos_auditoria WHERE tipo_evento = 'governanca.confirmada'"
    )
    assert len(audited) == 1
    assert audited[0].id_usuario_ator == administrador.account.id
    assert audited[0].detalhes["hash_transacao"] == hash_transacao


def test_tarifa_e_revogacao_sao_confirmadas_do_mesmo_jeito(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario
) -> None:
    administrador = Administrador(cliente_chain, novo_usuario)
    tarifa = administrador.post(
        CONFIRM,
        {
            "hashTransacao": _hash(
                ambiente_chain.transacao_owner(ambiente_chain.contract.functions.setTarifa(2 * 10**12))
            )
        },
    )
    assert tarifa.status_code == 201  # type: ignore[attr-defined]
    assert (tarifa.json()["tipo"], tarifa.json()["parametros"]) == ("set_tarifa", {"weiPorWh": str(2 * 10**12)})  # type: ignore[attr-defined]
    assert administrador.navegador.get("/api/v1/blockchain/estado").json()["tarifaWeiPorWh"] == str(2 * 10**12)

    revoke = administrador.post(
        CONFIRM,
        {
            "hashTransacao": _hash(
                ambiente_chain.transacao_owner(
                    ambiente_chain.contract.functions.revogarOperador(ambiente_chain.relayer.address)
                )
            )
        },
    )
    assert (revoke.status_code, revoke.json()["tipo"]) == (201, "revogar_operador")  # type: ignore[attr-defined]


def test_evidencia_que_nao_e_governanca_do_owner_e_recusada(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador = Administrador(cliente_chain, novo_usuario)
    w3, contract = ambiente_chain.w3, ambiente_chain.contract

    unknown = administrador.post(CONFIRM, {"hashTransacao": "0x" + "ab" * 32})
    assert (unknown.status_code, unknown.json()["erro"]["codigo"]) == (409, "transacao_nao_confirmada")  # type: ignore[attr-defined]

    plain_transfer = w3.eth.wait_for_transaction_receipt(
        w3.eth.send_transaction({"from": ambiente_chain.owner, "to": ambiente_chain.estranho, "value": 1})
    )
    wrong_target = administrador.post(CONFIRM, {"hashTransacao": _hash(plain_transfer)})
    assert wrong_target.json()["erro"]["codigo"] == "transacao_nao_suportada"  # type: ignore[attr-defined]

    reverted = w3.eth.wait_for_transaction_receipt(  # um estranho tentando governança: o contrato reverte
        contract.functions.setTarifa(1).transact({"from": ambiente_chain.estranho, "gas": 200_000})
    )
    assert reverted["status"] == 0
    falhou = administrador.post(CONFIRM, {"hashTransacao": _hash(reverted)})
    assert (falhou.status_code, falhou.json()["erro"]["codigo"]) == (422, "transacao_falhou")  # type: ignore[attr-defined]

    registered = ambiente_chain.transacao_owner(
        contract.functions.registrarMedidor(b"X".ljust(32, b"\0"), b"Y".ljust(32, b"\0"), 1)
    )
    not_governance = administrador.post(
        CONFIRM, {"hashTransacao": _hash(registered)}
    )  # função válida do owner, mas operacional
    assert (not_governance.status_code, not_governance.json()["erro"]["codigo"]) == (422, "transacao_nao_suportada")  # type: ignore[attr-defined]

    for corpo in (
        {"hashTransacao": "0x123"},
        {"hashTransacao": "ab" * 32},
        {},
        {"hashTransacao": "0x" + "ab" * 32, "tipo": "set_tarifa"},
    ):
        assert administrador.post(CONFIRM, corpo).status_code == 422, corpo  # type: ignore[attr-defined]
    assert linhas(banco, "SELECT count(*) AS n FROM operacoes_chain")[0].n == 0


def test_estado_da_chain_reflete_o_contrato(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario
) -> None:
    funcionario = novo_navegador(cliente_chain)
    entrar(funcionario, novo_usuario(perfil=Perfil.FUNCIONARIO))  # qualquer perfil autenticado vê o estado da rede

    status = funcionario.get("/api/v1/blockchain/estado").json()
    assert status == {
        "chainId": 31337,
        "enderecoRegistro": ambiente_chain.endereco,
        "owner": ambiente_chain.owner,
        "pausado": False,
        "tarifaWeiPorWh": str(10**12),
        "relayer": {"endereco": ambiente_chain.relayer.address, "autorizada": True, "isOwner": False},
    }
    ambiente_chain.transacao_owner(ambiente_chain.contract.functions.pausar())
    assert funcionario.get("/api/v1/blockchain/estado").json()["pausado"] is True
    assert cliente_chain.get("/api/v1/blockchain/estado").status_code == 401  # sem sessão não vê
