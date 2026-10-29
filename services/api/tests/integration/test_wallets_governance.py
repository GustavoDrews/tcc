"""Carteiras de operador e confirmação de transações do owner: o estado vale no contrato, a API só registra."""

from __future__ import annotations

from collections.abc import Callable

from fastapi.testclient import TestClient

from tcc_api.models import Role
from tests.integration.chain_env import ChainEnv
from tests.integration.conftest import Account, Database
from tests.integration.helpers import csrf_headers, login, new_client, rows

MakeUser = Callable[..., Account]
WALLETS = "/api/v1/wallets"
CONFIRM = "/api/v1/governance/transactions"


class Admin:
    def __init__(self, client: TestClient, make_user: MakeUser) -> None:
        self.browser = new_client(client)
        self.account = make_user(role=Role.ADMIN)
        self.headers = csrf_headers(login(self.browser, self.account))

    def post(self, path: str, body: dict[str, object]) -> object:
        return self.browser.post(path, json=body, headers=self.headers)


def _hash(receipt: object) -> str:
    return "0x" + receipt["transactionHash"].hex().removeprefix("0x")  # type: ignore[index]


def test_wallets_show_the_authorization_that_lives_in_the_contract(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin = Admin(chain_client, make_user)
    relayer, other = chain_env.relayer.address, chain_env.stranger

    created = admin.post(WALLETS, {"address": relayer.lower(), "label": "  Relayer da API  "})
    assert created.status_code == 201  # type: ignore[attr-defined]
    assert created.json() == {  # type: ignore[attr-defined]
        "id": created.json()["id"],  # type: ignore[attr-defined]
        "address": relayer,  # normalizado para EIP-55
        "label": "Relayer da API",
        "createdBy": str(admin.account.id),
        "createdAt": created.json()["createdAt"],  # type: ignore[attr-defined]
        "authorized": True,
        "isRelayer": True,
    }
    assert admin.post(WALLETS, {"address": other, "label": "Reserva"}).status_code == 201  # type: ignore[attr-defined]

    listed = {item["address"]: item for item in admin.browser.get(WALLETS).json()}
    assert listed[other]["authorized"] is False
    assert listed[other]["isRelayer"] is False

    # O owner autoriza no contrato (no produto, assinando no navegador): a lista muda sem nenhum registro na API.
    chain_env.owner_tx(chain_env.contract.functions.authorizeOperator(other))
    assert {item["address"]: item["authorized"] for item in admin.browser.get(WALLETS).json()}[other] is True
    chain_env.owner_tx(chain_env.contract.functions.revokeOperator(other))
    assert {item["address"]: item["authorized"] for item in admin.browser.get(WALLETS).json()}[other] is False

    stored = rows(database, "SELECT address, label FROM wallets ORDER BY created_at")
    assert [row.label for row in stored] == ["Relayer da API", "Reserva"]


def test_wallet_registration_refuses_duplicates_typos_and_the_owner(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin = Admin(chain_client, make_user)
    address = chain_env.stranger
    assert admin.post(WALLETS, {"address": address, "label": "Uma"}).status_code == 201  # type: ignore[attr-defined]

    duplicate = admin.post(WALLETS, {"address": address.lower(), "label": "Outra"})
    assert (duplicate.status_code, duplicate.json()["error"]["code"]) == (409, "wallet_exists")  # type: ignore[attr-defined]

    owner = admin.post(WALLETS, {"address": chain_env.owner, "label": "Owner"})
    assert (owner.status_code, owner.json()["error"]["code"]) == (422, "owner_is_implicit")  # type: ignore[attr-defined]

    swapped = address[:5] + address[5:].swapcase()  # checksum quebrado de propósito
    for body in (
        {"address": swapped, "label": "x"},
        {"address": "0x" + "0" * 40, "label": "x"},
        {"address": "não é um endereço", "label": "x"},
        {"address": address, "label": "   "},
        {"address": address, "label": "x" * 121},
        {"address": address, "label": "x", "authorized": True},
    ):
        assert admin.post(WALLETS, body).status_code == 422, body  # type: ignore[attr-defined]
    assert rows(database, "SELECT count(*) AS n FROM wallets")[0].n == 1


def test_confirming_an_owner_transaction_records_who_reported_it(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin, colleague = Admin(chain_client, make_user), Admin(chain_client, make_user)
    receipt = chain_env.owner_tx(chain_env.contract.functions.authorizeOperator(chain_env.stranger))
    tx_hash = _hash(receipt)

    first = admin.post(CONFIRM, {"txHash": tx_hash})
    assert first.status_code == 201  # type: ignore[attr-defined]
    body = first.json()  # type: ignore[attr-defined]
    assert (body["kind"], body["state"]) == ("authorize_operator", "confirmed")
    assert body["params"] == {"address": chain_env.stranger}
    assert body["signerAddress"] == chain_env.owner
    assert body["requestedBy"] == str(admin.account.id)
    assert body["txHash"] == tx_hash
    assert body["blockNumber"] == receipt["blockNumber"]

    again = admin.post(CONFIRM, {"txHash": tx_hash.upper().replace("0X", "0x")})  # caixa diferente: mesma transação
    other = colleague.post(CONFIRM, {"txHash": tx_hash})
    assert (again.status_code, other.status_code) == (200, 200)  # type: ignore[attr-defined]
    assert again.json()["id"] == other.json()["id"] == body["id"]  # type: ignore[attr-defined]
    assert rows(database, "SELECT count(*) AS n FROM chain_operations")[0].n == 1
    audited = rows(
        database, "SELECT actor_user_id, details FROM audit_events WHERE event_type = 'governance.confirmed'"
    )
    assert len(audited) == 1
    assert audited[0].actor_user_id == admin.account.id
    assert audited[0].details["tx_hash"] == tx_hash


def test_tariff_and_revocation_are_confirmed_the_same_way(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser
) -> None:
    admin = Admin(chain_client, make_user)
    tariff = admin.post(
        CONFIRM, {"txHash": _hash(chain_env.owner_tx(chain_env.contract.functions.setTariff(2 * 10**12)))}
    )
    assert tariff.status_code == 201  # type: ignore[attr-defined]
    assert (tariff.json()["kind"], tariff.json()["params"]) == ("set_tariff", {"weiPerWh": str(2 * 10**12)})  # type: ignore[attr-defined]
    assert admin.browser.get("/api/v1/chain/status").json()["tariffWeiPerWh"] == str(2 * 10**12)

    revoke = admin.post(
        CONFIRM,
        {"txHash": _hash(chain_env.owner_tx(chain_env.contract.functions.revokeOperator(chain_env.relayer.address)))},
    )
    assert (revoke.status_code, revoke.json()["kind"]) == (201, "revoke_operator")  # type: ignore[attr-defined]


def test_evidence_that_is_not_an_owner_governance_transaction_is_refused(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin = Admin(chain_client, make_user)
    w3, contract = chain_env.w3, chain_env.contract

    unknown = admin.post(CONFIRM, {"txHash": "0x" + "ab" * 32})
    assert (unknown.status_code, unknown.json()["error"]["code"]) == (409, "transaction_not_confirmed")  # type: ignore[attr-defined]

    plain_transfer = w3.eth.wait_for_transaction_receipt(
        w3.eth.send_transaction({"from": chain_env.owner, "to": chain_env.stranger, "value": 1})
    )
    wrong_target = admin.post(CONFIRM, {"txHash": _hash(plain_transfer)})
    assert wrong_target.json()["error"]["code"] == "unsupported_transaction"  # type: ignore[attr-defined]

    reverted = w3.eth.wait_for_transaction_receipt(  # um estranho tentando governança: o contrato reverte
        contract.functions.setTariff(1).transact({"from": chain_env.stranger, "gas": 200_000})
    )
    assert reverted["status"] == 0
    failed = admin.post(CONFIRM, {"txHash": _hash(reverted)})
    assert (failed.status_code, failed.json()["error"]["code"]) == (422, "transaction_failed")  # type: ignore[attr-defined]

    registered = chain_env.owner_tx(contract.functions.registerMeter(b"X".ljust(32, b"\0"), b"Y".ljust(32, b"\0"), 1))
    not_governance = admin.post(CONFIRM, {"txHash": _hash(registered)})  # função válida do owner, mas operacional
    assert (not_governance.status_code, not_governance.json()["error"]["code"]) == (422, "unsupported_transaction")  # type: ignore[attr-defined]

    for body in ({"txHash": "0x123"}, {"txHash": "ab" * 32}, {}, {"txHash": "0x" + "ab" * 32, "kind": "set_tariff"}):
        assert admin.post(CONFIRM, body).status_code == 422, body  # type: ignore[attr-defined]
    assert rows(database, "SELECT count(*) AS n FROM chain_operations")[0].n == 0


def test_chain_status_reflects_the_contract(chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser) -> None:
    employee = new_client(chain_client)
    login(employee, make_user(role=Role.EMPLOYEE))  # qualquer perfil autenticado vê o estado da rede

    status = employee.get("/api/v1/chain/status").json()
    assert status == {
        "chainId": 31337,
        "registryAddress": chain_env.address,
        "owner": chain_env.owner,
        "paused": False,
        "tariffWeiPerWh": str(10**12),
        "relayer": {"address": chain_env.relayer.address, "authorized": True, "isOwner": False},
    }
    chain_env.owner_tx(chain_env.contract.functions.pause())
    assert employee.get("/api/v1/chain/status").json()["paused"] is True
    assert chain_client.get("/api/v1/chain/status").status_code == 401  # sem sessão não vê
