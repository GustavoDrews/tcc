"""Operações do dia a dia pelo relayer, contra um EnergyRegistry real num Anvil efêmero."""

from __future__ import annotations

import threading
import uuid
from collections.abc import Callable
from typing import Any

import pytest
from eth_utils.crypto import keccak
from fastapi.testclient import TestClient
from httpx2 import Response

from tcc_api.chain.abi import load_abi
from tcc_api.chain.client import ALLOWED_RPC_METHODS, ChainClient, GuardedHTTPProvider
from tcc_api.config import Settings
from tcc_api.models import Role
from tests.integration.chain_env import DAY, ChainEnv
from tests.integration.conftest import Account, Database, FakeClock
from tests.integration.helpers import csrf_headers, execute, login, new_client, rows

MakeUser = Callable[..., Account]
REGISTER = {"deviceId": "DEMO-001", "deviceIdentity": "demo-identity-001", "firmwareVersion": 10100}


def bytes32(text: str) -> bytes:
    return text.encode().ljust(32, b"\0")


class Actor:
    def __init__(self, client: TestClient, make_user: MakeUser, role: Role = Role.ADMIN) -> None:
        self.browser = new_client(client)
        self.account = make_user(role=role)
        self.headers = csrf_headers(login(self.browser, self.account))

    def send(self, method: str, path: str, body: dict[str, Any] | None = None, *, key: str | None = None) -> Response:
        headers = {**self.headers, "Idempotency-Key": key or uuid.uuid4().hex}
        return self.browser.request(method, path, json=body, headers=headers)


def _register(actor: Actor, env: ChainEnv, name: str = "DEMO-001", *, customer: str | None = None) -> int:
    response = actor.send("POST", "/api/v1/meters", {**REGISTER, "deviceId": name, "deviceIdentity": f"id-{name}"})
    assert response.status_code == 201, response.text
    meter_id = int(response.json()["result"]["meterId"])
    if customer:
        assert actor.send("PUT", f"/api/v1/meters/{meter_id}/customer", {"customer": customer}).status_code == 201
    return meter_id


def _billable(actor: Actor, env: ChainEnv, name: str, customer: str) -> int:
    meter_id = _register(actor, env, name, customer=customer)
    for energy in (1000, 1600, 2300):
        env.record_reading(meter_id, energy)
    return meter_id


def test_the_relayer_registers_a_meter_and_assigns_the_customer(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    employee = Actor(chain_client, make_user, Role.EMPLOYEE)
    nonce_before = chain_env.w3.eth.get_transaction_count(chain_env.relayer.address)

    registered = employee.send("POST", "/api/v1/meters", REGISTER)
    assert registered.status_code == 201
    body = registered.json()
    assert body["state"] == "confirmed"
    assert body["result"] == {"meterId": 1}
    assert body["requestedBy"] == str(employee.account.id)
    assert body["requestedByUsername"] == employee.account.username
    assert body["signerAddress"] == chain_env.relayer.address
    assert body["nonce"] == nonce_before
    assert body["txHash"].startswith("0x")
    assert body["blockNumber"] > 0
    assert "rawTransaction" not in registered.text

    customer = chain_env.customers[0]
    assigned = employee.send("PUT", "/api/v1/meters/1/customer", {"customer": customer.lower()})
    assert assigned.status_code == 201

    meter = chain_env.contract.functions.getMeter(1).call()
    assert meter[1] == bytes32("DEMO-001")
    assert meter[2] == bytes32("demo-identity-001")
    assert meter[4] is True
    assert meter[6] == 10100
    assert chain_env.contract.functions.meterForDeviceId(bytes32("DEMO-001")).call() == 1
    assert chain_env.contract.functions.customerForMeter(1).call() == customer

    stored = rows(
        database,
        "SELECT kind, state, requested_by, nonce, tx_hash, raw_transaction, signer_address "
        "FROM chain_operations ORDER BY created_at",
    )
    assert [row.kind for row in stored] == ["register_meter", "set_meter_customer"]
    assert {row.requested_by for row in stored} == {employee.account.id}
    assert [row.nonce for row in stored] == [nonce_before, nonce_before + 1]
    for row in stored:
        # A transação assinada foi gravada, e o hash é exatamente o dos bytes gravados.
        assert "0x" + keccak(bytes(row.raw_transaction)).hex() == row.tx_hash
        assert row.signer_address == chain_env.relayer.address
        assert chain_env.w3.eth.get_transaction_receipt(row.tx_hash)["status"] == 1

    events = rows(
        database, "SELECT event_type, details FROM audit_events WHERE event_type LIKE 'operation.%' ORDER BY id"
    )
    assert [event.event_type for event in events] == [
        "operation.submitted",
        "operation.confirmed",
        "operation.submitted",
        "operation.confirmed",
    ]
    assert events[1].details["operation_kind"] == "register_meter"
    assert events[1].details["tx_hash"] == body["txHash"]


def test_a_flow_through_the_api_equals_the_same_flow_signed_by_the_owner(
    chain_client: TestClient, chain_env: ChainEnv, anvil_url: str, make_user: MakeUser
) -> None:
    from tests.integration import chain_env as chain_module

    direct = chain_module.deploy(anvil_url)
    customer = chain_env.customers[0]
    admin = Actor(chain_client, make_user)

    # Pela API (relayer):
    meter_id = _register(admin, chain_env, "DEMO-001", customer=customer)
    for energy in (1000, 1600, 2300):
        chain_env.record_reading(meter_id, energy)
    due = chain_env.now() + DAY
    created = admin.send(
        "POST", "/api/v1/bills", {"meterId": meter_id, "startReadingIndex": 0, "endReadingIndex": 2, "dueDate": due}
    )
    assert created.status_code == 201
    api_bill = chain_env.contract.functions.getBill(created.json()["result"]["billId"]).call()

    # Direto, assinado pelo owner, sem a API:
    direct.owner_tx(direct.contract.functions.registerMeter(bytes32("DEMO-001"), bytes32("id-DEMO-001"), 10100))
    direct.owner_tx(direct.contract.functions.setMeterCustomer(1, customer))
    for energy in (1000, 1600, 2300):
        direct.record_reading(1, energy)
    direct.owner_tx(direct.contract.functions.createBill(1, 0, 2, due))
    direct_bill = direct.contract.functions.getBill(1).call()

    # Bill: id, meterId, customer, periodStart, periodEnd, startIdx, endIdx, consumptionWh, tariff, amount, dueDate, ...
    for index in (0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 14):
        assert api_bill[index] == direct_bill[index], index
    # O ETH da cobrança continua indo ao owner, não ao relayer.
    assert chain_env.contract.functions.owner().call() == chain_env.owner


def test_batch_billing_isolates_failures_and_each_meter_gets_its_own_bill(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    employee = Actor(chain_client, make_user, Role.EMPLOYEE)
    meters = [_billable(employee, chain_env, f"LOTE-{n}", chain_env.customers[n]) for n in range(3)]
    due = chain_env.now() + DAY

    results = [
        employee.send(
            "POST", "/api/v1/bills", {"meterId": meter, "startReadingIndex": 0, "endReadingIndex": 2, "dueDate": due}
        )
        for meter in meters
    ]
    assert [response.status_code for response in results] == [201, 201, 201]
    bill_ids = [response.json()["result"]["billId"] for response in results]
    assert bill_ids == [1, 2, 3]
    amounts = {chain_env.contract.functions.getBill(bill).call()[9] for bill in bill_ids}
    assert amounts == {1300 * 10**12}  # (2300 - 1000) Wh x tarifa do contrato

    again = employee.send(
        "POST", "/api/v1/bills", {"meterId": meters[1], "startReadingIndex": 0, "endReadingIndex": 2, "dueDate": due}
    )
    assert again.status_code == 409
    assert again.json()["error"]["details"]["contractError"] == "BillAlreadyExists"
    assert chain_env.contract.functions.nextBillId().call() == 4  # nada novo foi criado
    states = [
        row.state
        for row in rows(database, "SELECT state FROM chain_operations WHERE kind = 'create_bill' ORDER BY created_at")
    ]
    assert states == ["confirmed", "confirmed", "confirmed", "failed"]


def test_repeating_a_request_with_the_same_key_sends_no_second_transaction(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin, other = Actor(chain_client, make_user), Actor(chain_client, make_user, Role.MANAGER)
    key = uuid.uuid4().hex
    first = admin.send("POST", "/api/v1/meters", REGISTER, key=key)
    nonce_after_first = chain_env.w3.eth.get_transaction_count(chain_env.relayer.address)

    replay = admin.send("POST", "/api/v1/meters", REGISTER, key=key)
    assert (first.status_code, replay.status_code) == (201, 200)
    assert replay.json()["id"] == first.json()["id"]
    assert replay.json()["txHash"] == first.json()["txHash"]
    assert chain_env.w3.eth.get_transaction_count(chain_env.relayer.address) == nonce_after_first
    assert chain_env.contract.functions.nextMeterId().call() == 2

    different = admin.send("POST", "/api/v1/meters", {**REGISTER, "deviceId": "OUTRO-1"}, key=key)
    assert (different.status_code, different.json()["error"]["code"]) == (409, "idempotency_conflict")

    # A mesma chave de OUTRO usuário é outro pedido: o escopo da chave é o usuário.
    third = other.send("POST", "/api/v1/meters", {**REGISTER, "deviceId": "OUTRO-2"}, key=key)
    assert third.status_code == 201
    assert rows(database, "SELECT count(*) AS n FROM chain_operations")[0].n == 2


@pytest.mark.parametrize("header", [None, "curta", "tem espaco no meio da chave", "x" * 81])
def test_every_write_needs_a_valid_idempotency_key(
    chain_client: TestClient, make_user: MakeUser, database: Database, header: str | None
) -> None:
    admin = Actor(chain_client, make_user)
    headers = dict(admin.headers)
    if header is not None:
        headers["Idempotency-Key"] = header
    response = admin.browser.post("/api/v1/meters", json=REGISTER, headers=headers)
    assert (response.status_code, response.json()["error"]["code"]) == (422, "idempotency_key_required")
    assert rows(database, "SELECT count(*) AS n FROM chain_operations")[0].n == 0


CONTRACT_CASES = [
    ("duplicate device", "POST", "/api/v1/meters", REGISTER, 409, "DeviceAlreadyRegistered"),
    ("unknown meter", "PUT", "/api/v1/meters/99/customer", {"customer": "{customer}"}, 404, "InvalidMeter"),
    (
        "customer already set",
        "PUT",
        "/api/v1/meters/1/customer",
        {"customer": "{other}"},
        409,
        "CustomerChangeRequiresNotice",
    ),
    ("tamper not detected", "POST", "/api/v1/meters/1/tamper/clear", {"reason": "OS 1"}, 409, "TamperNotDetected"),
    ("no pending change", "POST", "/api/v1/meters/1/customer-change/apply", None, 409, "NoPendingCustomerChange"),
    ("cancel without pending", "DELETE", "/api/v1/meters/1/customer-change", None, 409, "NoPendingCustomerChange"),
    ("unknown bill", "POST", "/api/v1/bills/99/cancel", {"reason": "erro"}, 404, "BillNotFound"),
    (
        "invalid period",
        "POST",
        "/api/v1/bills",
        {"meterId": 1, "startReadingIndex": 2, "endReadingIndex": 1, "dueDate": 4_000_000_000},
        422,
        "InvalidBillPeriod",
    ),
    (
        "due date in the past",
        "POST",
        "/api/v1/bills",
        {"meterId": 1, "startReadingIndex": 0, "endReadingIndex": 1, "dueDate": 1},
        422,
        "InvalidDueDate",
    ),
]


@pytest.mark.parametrize(
    ("name", "method", "path", "body", "status", "contract_error"), CONTRACT_CASES, ids=[c[0] for c in CONTRACT_CASES]
)
def test_contract_reverts_become_http_errors_without_sending_anything(
    chain_client: TestClient,
    chain_env: ChainEnv,
    make_user: MakeUser,
    database: Database,
    name: str,
    method: str,
    path: str,
    body: dict[str, Any] | None,
    status: int,
    contract_error: str,
) -> None:
    admin = Actor(chain_client, make_user)
    _billable(admin, chain_env, "DEMO-001", chain_env.customers[0])  # medidor 1 com cliente e 3 leituras
    if body:
        body = {
            k: v.format(customer=chain_env.customers[0], other=chain_env.customers[1]) if isinstance(v, str) else v
            for k, v in body.items()
        }
    nonce = chain_env.w3.eth.get_transaction_count(chain_env.relayer.address)
    key = uuid.uuid4().hex

    response = admin.send(method, path, body, key=key)

    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert error["code"] == "contract_revert"
    assert error["details"]["contractError"] == contract_error
    assert chain_env.w3.eth.get_transaction_count(chain_env.relayer.address) == nonce  # nenhum gás gasto
    failed = rows(
        database,
        "SELECT state, error_code, tx_hash, raw_transaction, result FROM chain_operations WHERE idempotency_key = :k",
        k=key,
    )[0]
    assert (failed.state, failed.error_code, failed.tx_hash, failed.raw_transaction) == (
        "failed",
        "simulation_reverted",
        None,
        None,
    )
    assert failed.result == {"contractError": contract_error}

    replay = admin.send(method, path, body, key=key)  # a mesma chave devolve o mesmo erro, sem novo pedido
    assert (replay.status_code, replay.json()["error"]["details"]["contractError"]) == (status, contract_error)
    assert rows(database, "SELECT count(*) AS n FROM chain_operations WHERE idempotency_key = :k", k=key)[0].n == 1


INVALID_REQUESTS = [
    ("POST", "/api/v1/meters", {**REGISTER, "deviceId": "tem espaço"}),
    ("POST", "/api/v1/meters", {**REGISTER, "deviceId": ""}),
    ("POST", "/api/v1/meters", {**REGISTER, "deviceId": "x" * 33}),
    ("POST", "/api/v1/meters", {**REGISTER, "deviceId": "-comeca-mal"}),
    ("POST", "/api/v1/meters", {**REGISTER, "deviceIdentity": ""}),
    ("POST", "/api/v1/meters", {**REGISTER, "deviceIdentity": "i" * 33}),
    ("POST", "/api/v1/meters", {**REGISTER, "deviceIdentity": "com\x00nulo"}),
    ("POST", "/api/v1/meters", {**REGISTER, "firmwareVersion": 0}),
    ("POST", "/api/v1/meters", {**REGISTER, "firmwareVersion": -1}),
    ("POST", "/api/v1/meters", {**REGISTER, "firmwareVersion": 10**9}),
    ("POST", "/api/v1/meters", {**REGISTER, "firmwareVersion": "abc"}),
    ("POST", "/api/v1/meters", {**REGISTER, "requestedBy": str(uuid.uuid4())}),
    ("POST", "/api/v1/meters", {**REGISTER, "role": "admin"}),
    ("PUT", "/api/v1/meters/1/customer", {"customer": "0x123"}),
    ("PUT", "/api/v1/meters/1/customer", {"customer": "0x" + "0" * 40}),
    ("PUT", "/api/v1/meters/1/customer", {"customer": "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01"}),  # checksum errado
    ("PUT", "/api/v1/meters/0/customer", {"customer": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"}),
    ("PUT", "/api/v1/meters/-1/customer", {"customer": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"}),
    ("PUT", "/api/v1/meters/1/firmware-version", {"firmwareVersion": 0}),
    ("POST", "/api/v1/meters/1/tamper/clear", {"reason": "   "}),
    ("POST", "/api/v1/meters/1/tamper/clear", {"reason": "r" * 281}),
    ("POST", "/api/v1/bills/1/cancel", {"reason": ""}),
    ("POST", "/api/v1/bills", {"meterId": 1, "startReadingIndex": -1, "endReadingIndex": 1, "dueDate": 4_000_000_000}),
    (
        "POST",
        "/api/v1/bills",
        {"meterId": 1, "startReadingIndex": 0, "endReadingIndex": 2**256, "dueDate": 4_000_000_000},
    ),
    ("POST", "/api/v1/bills", {"meterId": 0, "startReadingIndex": 0, "endReadingIndex": 1, "dueDate": 4_000_000_000}),
    (
        "POST",
        "/api/v1/bills",
        {"meterId": 1, "startReadingIndex": "um", "endReadingIndex": 1, "dueDate": 4_000_000_000},
    ),
    ("POST", "/api/v1/bills", {"meterId": 1, "startReadingIndex": 0, "endReadingIndex": 1}),
]


@pytest.mark.parametrize(
    ("method", "path", "body"), INVALID_REQUESTS, ids=[f"{m} {p} #{i}" for i, (m, p, _) in enumerate(INVALID_REQUESTS)]
)
def test_invalid_input_is_refused_at_the_boundary_before_any_operation_exists(
    chain_client: TestClient, make_user: MakeUser, database: Database, method: str, path: str, body: dict[str, Any]
) -> None:
    admin = Actor(chain_client, make_user)
    response = admin.send(method, path, body)
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert rows(database, "SELECT count(*) AS n FROM chain_operations")[0].n == 0


def test_a_revoked_relayer_cannot_operate_and_the_failure_is_visible(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin = Actor(chain_client, make_user)
    assert admin.send("POST", "/api/v1/meters", REGISTER).status_code == 201
    status = admin.browser.get("/api/v1/chain/status").json()
    assert status["relayer"] == {"address": chain_env.relayer.address, "authorized": True, "isOwner": False}

    chain_env.owner_tx(chain_env.contract.functions.revokeOperator(chain_env.relayer.address))
    response = admin.send("POST", "/api/v1/meters", {**REGISTER, "deviceId": "DEMO-002"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "relayer_not_authorized"
    assert response.json()["error"]["details"]["contractError"] == "NotOperator"
    assert admin.browser.get("/api/v1/chain/status").json()["relayer"]["authorized"] is False
    assert admin.browser.get("/readyz").json()["checks"]["relayer"] == "not_authorized"
    assert chain_env.contract.functions.nextMeterId().call() == 2  # o que já existia fica; nada novo entrou

    chain_env.owner_tx(chain_env.contract.functions.authorizeOperator(chain_env.relayer.address))
    assert admin.send("POST", "/api/v1/meters", {**REGISTER, "deviceId": "DEMO-002"}).status_code == 201
    assert rows(database, "SELECT count(*) AS n FROM chain_operations WHERE state = 'failed'")[0].n == 1


def test_a_relayer_without_funds_returns_503_and_nothing_is_recorded_as_sent(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin = Actor(chain_client, make_user)
    chain_env.rpc("anvil_setBalance", chain_env.relayer.address, "0x0")
    response = admin.send("POST", "/api/v1/meters", REGISTER)
    assert (response.status_code, response.json()["error"]["code"]) == (503, "relayer_without_funds")
    failed = rows(database, "SELECT state, error_code, tx_hash, raw_transaction, nonce FROM chain_operations")[0]
    # O nó recusou o envio: a transação nunca existiu na rede, então nada dela fica gravado.
    assert tuple(failed) == ("failed", "insufficient_funds", None, None, None)
    chain_env.rpc("anvil_setBalance", chain_env.relayer.address, hex(10**19))
    assert admin.send("POST", "/api/v1/meters", REGISTER).status_code == 201  # mesmos bytes de antes, agora aceitos


def test_without_a_receipt_the_outcome_is_unknown_and_reconciles_without_resending(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin = Actor(chain_client, make_user)
    chain_env.set_automine(False)
    key = uuid.uuid4().hex

    pending = admin.send("POST", "/api/v1/meters", REGISTER, key=key)
    assert pending.status_code == 202
    body = pending.json()
    assert body["state"] == "unknown"
    assert body["txHash"]
    assert body["result"] is None
    pool_nonce = chain_env.w3.eth.get_transaction_count(chain_env.relayer.address, "pending")

    again = admin.send("POST", "/api/v1/meters", REGISTER, key=key)  # nada de segunda transação
    assert again.status_code == 202
    assert again.json()["id"] == body["id"]
    assert chain_env.w3.eth.get_transaction_count(chain_env.relayer.address, "pending") == pool_nonce

    chain_env.mine()
    done = admin.browser.get(f"/api/v1/operations/{body['id']}")
    assert done.status_code == 200
    assert done.json()["state"] == "confirmed"
    assert done.json()["result"] == {"meterId": 1}
    assert admin.send("POST", "/api/v1/meters", REGISTER, key=key).status_code == 200
    kinds = [
        row.event_type
        for row in rows(database, "SELECT event_type FROM audit_events WHERE event_type LIKE 'operation.%' ORDER BY id")
    ]
    assert kinds == ["operation.submitted", "operation.unknown", "operation.confirmed"]


def test_a_transaction_the_node_forgot_is_resent_with_the_same_bytes(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, clock: FakeClock
) -> None:
    admin = Actor(chain_client, make_user)
    chain_env.set_automine(False)
    body = admin.send("POST", "/api/v1/meters", REGISTER).json()
    chain_env.rpc("anvil_dropTransaction", body["txHash"])
    assert chain_env.w3.eth.get_transaction_count(chain_env.relayer.address, "pending") == body["nonce"]  # sumiu do nó

    clock.advance(seconds=10)  # passou do tempo de reenvio (5 s), não do limite (60 s)
    still = admin.browser.get(f"/api/v1/operations/{body['id']}").json()
    assert still["state"] == "unknown"
    assert still["txHash"] == body["txHash"]
    assert chain_env.w3.eth.get_transaction_count(chain_env.relayer.address, "pending") == body["nonce"] + 1  # voltou

    chain_env.mine()
    final = admin.browser.get(f"/api/v1/operations/{body['id']}").json()
    assert final["state"] == "confirmed"
    assert final["txHash"] == body["txHash"]
    assert chain_env.contract.functions.nextMeterId().call() == 2  # um medidor só: mesmos bytes, sem duplicar


def test_a_lost_transaction_is_marked_failed_after_the_limit_and_can_be_retried_with_a_new_key(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, clock: FakeClock
) -> None:
    admin = Actor(chain_client, make_user)
    chain_env.set_automine(False)
    key = uuid.uuid4().hex
    body = admin.send("POST", "/api/v1/meters", REGISTER, key=key).json()
    chain_env.rpc("anvil_dropTransaction", body["txHash"])

    clock.advance(seconds=61)
    lost = admin.browser.get(f"/api/v1/operations/{body['id']}").json()
    assert (lost["state"], lost["errorCode"]) == ("failed", "dropped")
    replay = admin.send("POST", "/api/v1/meters", REGISTER, key=key)
    assert (replay.status_code, replay.json()["error"]["details"]["reason"]) == (409, "dropped")

    chain_env.set_automine(True)
    assert admin.send("POST", "/api/v1/meters", REGISTER).status_code == 201  # nova chave, nova tentativa


def test_operations_from_a_recreated_chain_are_not_left_hanging(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, database: Database
) -> None:
    admin = Actor(chain_client, make_user)
    chain_env.set_automine(False)
    body = admin.send("POST", "/api/v1/meters", REGISTER).json()
    execute(database, "UPDATE chain_operations SET chain_epoch = 'outra-cadeia' WHERE id = :id", id=body["id"])
    done = admin.browser.get(f"/api/v1/operations/{body['id']}").json()
    assert (done["state"], done["errorCode"]) == ("failed", "chain_reset")


def test_concurrent_requests_get_distinct_consecutive_nonces(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser
) -> None:
    actors = [Actor(chain_client, make_user) for _ in range(4)]
    start = chain_env.w3.eth.get_transaction_count(chain_env.relayer.address)
    barrier, results = threading.Barrier(len(actors)), []

    def fire(index: int, actor: Actor) -> None:
        barrier.wait()
        results.append(actor.send("POST", "/api/v1/meters", {**REGISTER, "deviceId": f"PAR-{index}"}))

    threads = [threading.Thread(target=fire, args=(index, actor)) for index, actor in enumerate(actors)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(response.status_code for response in results) == [201] * 4
    assert sorted(response.json()["nonce"] for response in results) == list(range(start, start + 4))
    assert chain_env.contract.functions.nextMeterId().call() == 5


def test_only_signed_transactions_leave_the_api_and_only_allowed_methods(
    chain_client: TestClient,
    chain_settings: Settings,
    chain_env: ChainEnv,
    make_user: MakeUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    used: list[str] = []
    original = GuardedHTTPProvider.make_request

    def spy(self: GuardedHTTPProvider, method: Any, params: Any) -> Any:
        used.append(str(method))
        return original(self, method, params)

    monkeypatch.setattr(GuardedHTTPProvider, "make_request", spy)
    # O web3 monta a cadeia de requisições na primeira chamada; um cliente novo nasce depois do espião.
    chain_client.app.state.chain = ChainClient(chain_settings, load_abi(chain_settings.abi_path))
    admin = Actor(chain_client, make_user)
    _billable(admin, chain_env, "DEMO-001", chain_env.customers[0])
    admin.browser.get("/api/v1/chain/status")
    admin.browser.get("/readyz")

    assert "eth_sendRawTransaction" in used
    assert set(used) <= ALLOWED_RPC_METHODS
    assert not {"eth_sendTransaction", "eth_accounts", "eth_sign"} & set(used)
    assert not [method for method in used if method.startswith(("anvil_", "evm_", "hardhat_"))]


def test_each_role_can_only_run_its_own_operations(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser
) -> None:
    employee, manager, admin = (
        Actor(chain_client, make_user, role) for role in (Role.EMPLOYEE, Role.MANAGER, Role.ADMIN)
    )
    meter_id = _billable(employee, chain_env, "DEMO-001", chain_env.customers[0])  # cadastro, cliente e leituras
    due = chain_env.now() + DAY
    bill = employee.send(
        "POST", "/api/v1/bills", {"meterId": meter_id, "startReadingIndex": 0, "endReadingIndex": 1, "dueDate": due}
    )
    assert bill.status_code == 201  # o funcionário fatura
    bill_id = bill.json()["result"]["billId"]

    forbidden = [
        employee.send("POST", f"/api/v1/bills/{bill_id}/cancel", {"reason": "errado"}),
        employee.send("POST", f"/api/v1/meters/{meter_id}/deactivate"),
        employee.send("POST", f"/api/v1/meters/{meter_id}/tamper/clear", {"reason": "OS"}),
        employee.send("POST", f"/api/v1/meters/{meter_id}/customer-change", {"customer": chain_env.customers[1]}),
        employee.send("PUT", f"/api/v1/meters/{meter_id}/firmware-version", {"firmwareVersion": 10200}),
    ]
    assert [response.status_code for response in forbidden] == [403] * 5
    assert chain_env.contract.functions.getBill(bill_id).call()[14] is False  # a cobrança segue ativa

    assert manager.send("POST", f"/api/v1/bills/{bill_id}/cancel", {"reason": "tarifa errada"}).status_code == 201
    assert chain_env.contract.functions.getBill(bill_id).call()[14] is True
    assert admin.send("POST", f"/api/v1/meters/{meter_id}/deactivate").status_code == 201
    assert manager.send("POST", f"/api/v1/meters/{meter_id}/activate").status_code == 201


def test_customer_change_goes_through_the_public_notice(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser
) -> None:
    manager = Actor(chain_client, make_user, Role.MANAGER)
    meter_id = _register(manager, chain_env, "DEMO-001", customer=chain_env.customers[0])

    proposed = manager.send("POST", f"/api/v1/meters/{meter_id}/customer-change", {"customer": chain_env.customers[1]})
    assert proposed.status_code == 201
    early = manager.send("POST", f"/api/v1/meters/{meter_id}/customer-change/apply")
    assert (early.status_code, early.json()["error"]["details"]["contractError"]) == (
        409,
        "CustomerChangeNoticeNotElapsed",
    )

    chain_env.increase_time(7 * DAY + 1)
    assert manager.send("POST", f"/api/v1/meters/{meter_id}/customer-change/apply").status_code == 201
    assert chain_env.contract.functions.customerForMeter(meter_id).call() == chain_env.customers[1]

    assert (
        manager.send(
            "POST", f"/api/v1/meters/{meter_id}/customer-change", {"customer": chain_env.customers[2]}
        ).status_code
        == 201
    )
    assert manager.send("DELETE", f"/api/v1/meters/{meter_id}/customer-change").status_code == 201
    assert chain_env.contract.functions.getCustomerChange(meter_id).call()[0] == "0x" + "0" * 40


def test_tamper_is_cleared_with_a_reason_that_goes_to_the_public_event(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser
) -> None:
    manager = Actor(chain_client, make_user, Role.MANAGER)
    meter_id = _register(manager, chain_env, "DEMO-001", customer=chain_env.customers[0])
    chain_env.record_reading(meter_id, 100, tamper=True)
    assert chain_env.contract.functions.getMeter(meter_id).call()[7] is True

    cleared = manager.send("POST", f"/api/v1/meters/{meter_id}/tamper/clear", {"reason": "OS 4521: vistoria concluída"})
    assert cleared.status_code == 201
    assert chain_env.contract.functions.getMeter(meter_id).call()[7] is False
    receipt = chain_env.w3.eth.get_transaction_receipt(cleared.json()["txHash"])
    event = chain_env.contract.events.TamperCleared().process_receipt(receipt)[0]["args"]
    assert event["reason"] == "OS 4521: vistoria concluída"


def test_the_operations_history_shows_each_user_only_what_they_may_see(
    chain_client: TestClient, chain_env: ChainEnv, make_user: MakeUser, clock: FakeClock
) -> None:
    employee, other, manager = (
        Actor(chain_client, make_user, role) for role in (Role.EMPLOYEE, Role.EMPLOYEE, Role.MANAGER)
    )
    mine = employee.send("POST", "/api/v1/meters", REGISTER).json()
    clock.advance(seconds=1)  # o relógio da API é de teste: sem avançar, as duas operações teriam o mesmo instante
    theirs = other.send("POST", "/api/v1/meters", {**REGISTER, "deviceId": "OUTRO-1"}).json()

    own = employee.browser.get("/api/v1/operations").json()
    assert [item["id"] for item in own] == [mine["id"]]
    assert employee.browser.get(f"/api/v1/operations/{mine['id']}").status_code == 200
    assert employee.browser.get(f"/api/v1/operations/{theirs['id']}").status_code == 404  # não revela que existe

    everything = manager.browser.get("/api/v1/operations").json()
    assert {item["id"] for item in everything} == {mine["id"], theirs["id"]}
    assert everything[0]["id"] == theirs["id"]  # mais recente primeiro
    assert [
        item["id"]
        for item in manager.browser.get("/api/v1/operations", params={"requestedBy": str(other.account.id)}).json()
    ] == [theirs["id"]]
    assert manager.browser.get("/api/v1/operations", params={"kind": "create_bill"}).json() == []
    assert (
        manager.browser.get("/api/v1/operations", params={"state": "confirmed", "limit": 1}).json()[0]["id"]
        == theirs["id"]
    )
    assert manager.browser.get("/api/v1/operations", params={"limit": 0}).status_code == 422
    assert manager.browser.get(f"/api/v1/operations/{uuid.uuid4()}").status_code == 404
    assert "rawTransaction" not in manager.browser.get("/api/v1/operations").text
