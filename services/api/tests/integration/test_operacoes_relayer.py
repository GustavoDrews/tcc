"""Operações do dia a dia pelo relayer, contra um RegistroEnergia real num Anvil efêmero."""

from __future__ import annotations

import threading
import uuid
from collections.abc import Callable
from typing import Any

import pytest
from eth_utils.crypto import keccak
from fastapi.testclient import TestClient
from httpx2 import Response

from tcc_api.chain.abi import carregar_abi
from tcc_api.chain.cliente import METODOS_RPC_PERMITIDOS, ClienteChain, ProvedorHttpProtegido
from tcc_api.config import Configuracao
from tcc_api.modelos import Perfil
from tests.integration.ambiente_chain import DIA, AmbienteChain
from tests.integration.auxiliares import cabecalhos_csrf, entrar, executar, linhas, novo_navegador
from tests.integration.conftest import Account, Banco, RelogioFalso

NovoUsuario = Callable[..., Account]
CADASTRO = {"idDispositivo": "DEMO-001", "identidadeDispositivo": "demo-identity-001", "versaoFirmware": 10100}


def bytes32(text: str) -> bytes:
    return text.encode().ljust(32, b"\0")


class Ator:
    def __init__(
        self, navegador_teste: TestClient, novo_usuario: NovoUsuario, perfil: Perfil = Perfil.ADMINISTRADOR
    ) -> None:
        self.navegador = novo_navegador(navegador_teste)
        self.account = novo_usuario(perfil=perfil)
        self.headers = cabecalhos_csrf(entrar(self.navegador, self.account))

    def enviar(
        self, metodo: str, caminho: str, corpo: dict[str, Any] | None = None, *, chave: str | None = None
    ) -> Response:
        headers = {**self.headers, "Idempotency-Key": chave or uuid.uuid4().hex}
        return self.navegador.request(metodo, caminho, json=corpo, headers=headers)


def _cadastrar(ator: Ator, env: AmbienteChain, name: str = "DEMO-001", *, cliente: str | None = None) -> int:
    resposta = ator.enviar(
        "POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": name, "identidadeDispositivo": f"id-{name}"}
    )
    assert resposta.status_code == 201, resposta.text
    id_medidor = int(resposta.json()["resultado"]["idMedidor"])
    if cliente:
        assert ator.enviar("PUT", f"/api/v1/medidores/{id_medidor}/cliente", {"cliente": cliente}).status_code == 201
    return id_medidor


def _cobravel(ator: Ator, env: AmbienteChain, name: str, cliente: str) -> int:
    id_medidor = _cadastrar(ator, env, name, cliente=cliente)
    for energia in (1000, 1600, 2300):
        env.registrar_leitura(id_medidor, energia)
    return id_medidor


def test_relayer_cadastra_medidor_e_associa_cliente(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    funcionario = Ator(cliente_chain, novo_usuario, Perfil.FUNCIONARIO)
    nonce_before = ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address)

    registered = funcionario.enviar("POST", "/api/v1/medidores", CADASTRO)
    assert registered.status_code == 201
    corpo = registered.json()
    assert corpo["estado"] == "confirmada"
    assert corpo["resultado"] == {"idMedidor": 1}
    assert corpo["solicitadoPor"] == str(funcionario.account.id)
    assert corpo["usuarioSolicitante"] == funcionario.account.usuario
    assert corpo["enderecoAssinante"] == ambiente_chain.relayer.address
    assert corpo["nonce"] == nonce_before
    assert corpo["hashTransacao"].startswith("0x")
    assert corpo["numeroBloco"] > 0
    assert "rawTransaction" not in registered.text

    cliente = ambiente_chain.clientes[0]
    assigned = funcionario.enviar("PUT", "/api/v1/medidores/1/cliente", {"cliente": cliente.lower()})
    assert assigned.status_code == 201

    medidor = ambiente_chain.contract.functions.getMedidor(1).call()
    assert medidor[1] == bytes32("DEMO-001")
    assert medidor[2] == bytes32("demo-identity-001")
    assert medidor[4] is True
    assert medidor[6] == 10100
    assert ambiente_chain.contract.functions.medidorDoDispositivo(bytes32("DEMO-001")).call() == 1
    assert ambiente_chain.contract.functions.clienteDoMedidor(1).call() == cliente

    gravado = linhas(
        banco,
        "SELECT tipo, estado, solicitado_por, nonce, hash_transacao, transacao_assinada, endereco_assinante "
        "FROM operacoes_chain ORDER BY criado_em",
    )
    assert [linha.tipo for linha in gravado] == ["registrar_medidor", "set_cliente_medidor"]
    assert {linha.solicitado_por for linha in gravado} == {funcionario.account.id}
    assert [linha.nonce for linha in gravado] == [nonce_before, nonce_before + 1]
    for linha in gravado:
        # A transação assinada foi gravada, e o hash é exatamente o dos bytes gravados.
        assert "0x" + keccak(bytes(linha.transacao_assinada)).hex() == linha.hash_transacao
        assert linha.endereco_assinante == ambiente_chain.relayer.address
        assert ambiente_chain.w3.eth.get_transaction_receipt(linha.hash_transacao)["status"] == 1

    eventos = linhas(
        banco, "SELECT tipo_evento, detalhes FROM eventos_auditoria WHERE tipo_evento LIKE 'operacao.%' ORDER BY id"
    )
    assert [evento.tipo_evento for evento in eventos] == [
        "operacao.enviada",
        "operacao.confirmada",
        "operacao.enviada",
        "operacao.confirmada",
    ]
    assert eventos[1].detalhes["tipo_operacao"] == "registrar_medidor"
    assert eventos[1].detalhes["hash_transacao"] == corpo["hashTransacao"]


def test_fluxo_pela_api_igual_ao_mesmo_fluxo_assinado_pelo_owner(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, url_anvil: str, novo_usuario: NovoUsuario
) -> None:
    from tests.integration import ambiente_chain as modulo_chain

    direto = modulo_chain.deploy(url_anvil)
    cliente = ambiente_chain.clientes[0]
    administrador = Ator(cliente_chain, novo_usuario)

    # Pela API (relayer):
    id_medidor = _cadastrar(administrador, ambiente_chain, "DEMO-001", cliente=cliente)
    for energia in (1000, 1600, 2300):
        ambiente_chain.registrar_leitura(id_medidor, energia)
    vencimento = ambiente_chain.agora() + DIA
    criada = administrador.enviar(
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": id_medidor, "indiceLeituraInicial": 0, "indiceLeituraFinal": 2, "vencimento": vencimento},
    )
    assert criada.status_code == 201
    cobranca_api = ambiente_chain.contract.functions.getCobranca(criada.json()["resultado"]["idCobranca"]).call()

    # Direto, assinado pelo owner, sem a API:
    direto.transacao_owner(
        direto.contract.functions.registrarMedidor(bytes32("DEMO-001"), bytes32("id-DEMO-001"), 10100)
    )
    direto.transacao_owner(direto.contract.functions.setClienteMedidor(1, cliente))
    for energia in (1000, 1600, 2300):
        direto.registrar_leitura(1, energia)
    direto.transacao_owner(direto.contract.functions.criarCobranca(1, 0, 2, vencimento))
    cobranca_direta = direto.contract.functions.getCobranca(1).call()

    # Cobranca: id, idMedidor, cliente, inicioPeriodo, fimPeriodo, indices, consumoWh, tarifa, valor, vencimento...
    for index in (0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 14):
        assert cobranca_api[index] == cobranca_direta[index], index
    # O ETH da cobrança continua indo ao owner, não ao relayer.
    assert ambiente_chain.contract.functions.owner().call() == ambiente_chain.owner


def test_cobranca_em_lote_isola_falhas_e_cada_medidor_tem_a_sua(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    funcionario = Ator(cliente_chain, novo_usuario, Perfil.FUNCIONARIO)
    ids_medidores = [_cobravel(funcionario, ambiente_chain, f"LOTE-{n}", ambiente_chain.clientes[n]) for n in range(3)]
    vencimento = ambiente_chain.agora() + DIA

    resultados = [
        funcionario.enviar(
            "POST",
            "/api/v1/cobrancas",
            {"idMedidor": medidor, "indiceLeituraInicial": 0, "indiceLeituraFinal": 2, "vencimento": vencimento},
        )
        for medidor in ids_medidores
    ]
    assert [resposta.status_code for resposta in resultados] == [201, 201, 201]
    ids_cobrancas = [resposta.json()["resultado"]["idCobranca"] for resposta in resultados]
    assert ids_cobrancas == [1, 2, 3]
    valores = {ambiente_chain.contract.functions.getCobranca(cobranca).call()[9] for cobranca in ids_cobrancas}
    assert valores == {1300 * 10**12}  # (2300 - 1000) Wh x tarifa do contrato

    de_novo = funcionario.enviar(
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": ids_medidores[1], "indiceLeituraInicial": 0, "indiceLeituraFinal": 2, "vencimento": vencimento},
    )
    assert de_novo.status_code == 409
    assert de_novo.json()["erro"]["detalhes"]["erroContrato"] == "CobrancaJaExiste"
    assert ambiente_chain.contract.functions.proximoIdCobranca().call() == 4  # nada novo foi criado
    states = [
        linha.estado
        for linha in linhas(
            banco, "SELECT estado FROM operacoes_chain WHERE tipo = 'criar_cobranca' ORDER BY criado_em"
        )
    ]
    assert states == ["confirmada", "confirmada", "confirmada", "falhou"]


def test_repetir_pedido_com_a_mesma_chave_nao_envia_segunda_transacao(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador, outro = Ator(cliente_chain, novo_usuario), Ator(cliente_chain, novo_usuario, Perfil.GERENTE)
    chave = uuid.uuid4().hex
    primeiro = administrador.enviar("POST", "/api/v1/medidores", CADASTRO, chave=chave)
    nonce_depois_do_primeiro = ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address)

    repeticao = administrador.enviar("POST", "/api/v1/medidores", CADASTRO, chave=chave)
    assert (primeiro.status_code, repeticao.status_code) == (201, 200)
    assert repeticao.json()["id"] == primeiro.json()["id"]
    assert repeticao.json()["hashTransacao"] == primeiro.json()["hashTransacao"]
    assert ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address) == nonce_depois_do_primeiro
    assert ambiente_chain.contract.functions.proximoIdMedidor().call() == 2

    different = administrador.enviar("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "OUTRO-1"}, chave=chave)
    assert (different.status_code, different.json()["erro"]["codigo"]) == (409, "conflito_idempotencia")

    # A mesma chave de OUTRO usuário é outro pedido: o escopo da chave é o usuário.
    third = outro.enviar("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "OUTRO-2"}, chave=chave)
    assert third.status_code == 201
    assert linhas(banco, "SELECT count(*) AS n FROM operacoes_chain")[0].n == 2


@pytest.mark.parametrize("header", [None, "curta", "tem espaco no meio da chave", "x" * 81])
def test_toda_escrita_exige_chave_de_idempotencia_valida(
    cliente_chain: TestClient, novo_usuario: NovoUsuario, banco: Banco, header: str | None
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    headers = dict(administrador.headers)
    if header is not None:
        headers["Idempotency-Key"] = header
    resposta = administrador.navegador.post("/api/v1/medidores", json=CADASTRO, headers=headers)
    assert (resposta.status_code, resposta.json()["erro"]["codigo"]) == (422, "chave_idempotencia_obrigatoria")
    assert linhas(banco, "SELECT count(*) AS n FROM operacoes_chain")[0].n == 0


CASOS_CONTRATO = [
    ("dispositivo duplicado", "POST", "/api/v1/medidores", CADASTRO, 409, "DispositivoJaRegistrado"),
    ("medidor desconhecido", "PUT", "/api/v1/medidores/99/cliente", {"cliente": "{cliente}"}, 404, "MedidorInvalido"),
    (
        "cliente já associado",
        "PUT",
        "/api/v1/medidores/1/cliente",
        {"cliente": "{outro}"},
        409,
        "TrocaClienteExigeAviso",
    ),
    (
        "sem violação",
        "POST",
        "/api/v1/medidores/1/violacao/regularizar",
        {"motivo": "OS 1"},
        409,
        "ViolacaoNaoDetectada",
    ),
    ("sem troca pendente", "POST", "/api/v1/medidores/1/troca-cliente/aplicar", None, 409, "SemTrocaClientePendente"),
    ("cancelar sem pendente", "DELETE", "/api/v1/medidores/1/troca-cliente", None, 409, "SemTrocaClientePendente"),
    ("cobrança desconhecida", "POST", "/api/v1/cobrancas/99/cancelar", {"motivo": "erro"}, 404, "CobrancaInexistente"),
    (
        "período inválido",
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": 1, "indiceLeituraInicial": 2, "indiceLeituraFinal": 1, "vencimento": 4_000_000_000},
        422,
        "PeriodoCobrancaInvalido",
    ),
    (
        "vencimento no passado",
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": 1, "indiceLeituraInicial": 0, "indiceLeituraFinal": 1, "vencimento": 1},
        422,
        "VencimentoInvalido",
    ),
]


@pytest.mark.parametrize(
    ("caso", "metodo", "caminho", "corpo", "status", "erro_contrato"),
    CASOS_CONTRATO,
    ids=[c[0] for c in CASOS_CONTRATO],
)
def test_revert_do_contrato_vira_erro_http_sem_enviar_nada(
    cliente_chain: TestClient,
    ambiente_chain: AmbienteChain,
    novo_usuario: NovoUsuario,
    banco: Banco,
    caso: str,
    metodo: str,
    caminho: str,
    corpo: dict[str, Any] | None,
    status: int,
    erro_contrato: str,
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    _cobravel(
        administrador, ambiente_chain, "DEMO-001", ambiente_chain.clientes[0]
    )  # medidor 1 com cliente e 3 leituras
    if corpo:
        corpo = {
            k: v.format(cliente=ambiente_chain.clientes[0], outro=ambiente_chain.clientes[1])
            if isinstance(v, str)
            else v
            for k, v in corpo.items()
        }
    nonce = ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address)
    chave = uuid.uuid4().hex

    resposta = administrador.enviar(metodo, caminho, corpo, chave=chave)

    assert resposta.status_code == status, resposta.text
    erro = resposta.json()["erro"]
    assert erro["codigo"] == "contrato_reverteu"
    assert erro["detalhes"]["erroContrato"] == erro_contrato
    assert ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address) == nonce  # nenhum gás gasto
    falhou = linhas(
        banco,
        "SELECT estado, codigo_erro, hash_transacao, transacao_assinada, resultado FROM operacoes_chain "
        "WHERE chave_idempotencia = :k",
        k=chave,
    )[0]
    assert (falhou.estado, falhou.codigo_erro, falhou.hash_transacao, falhou.transacao_assinada) == (
        "falhou",
        "simulacao_reverteu",
        None,
        None,
    )
    assert falhou.resultado == {"erroContrato": erro_contrato}

    repeticao = administrador.enviar(
        metodo, caminho, corpo, chave=chave
    )  # a mesma chave devolve o mesmo erro, sem novo pedido
    assert (repeticao.status_code, repeticao.json()["erro"]["detalhes"]["erroContrato"]) == (status, erro_contrato)
    assert linhas(banco, "SELECT count(*) AS n FROM operacoes_chain WHERE chave_idempotencia = :k", k=chave)[0].n == 1


PEDIDOS_INVALIDOS = [
    ("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "tem espaço"}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": ""}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "x" * 33}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "-comeca-mal"}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "identidadeDispositivo": ""}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "identidadeDispositivo": "i" * 33}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "identidadeDispositivo": "com\x00nulo"}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "versaoFirmware": 0}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "versaoFirmware": -1}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "versaoFirmware": 10**9}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "versaoFirmware": "abc"}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "solicitadoPor": str(uuid.uuid4())}),
    ("POST", "/api/v1/medidores", {**CADASTRO, "perfil": "administrador"}),
    ("PUT", "/api/v1/medidores/1/cliente", {"cliente": "0x123"}),
    ("PUT", "/api/v1/medidores/1/cliente", {"cliente": "0x" + "0" * 40}),
    (
        "PUT",
        "/api/v1/medidores/1/cliente",
        {"cliente": "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01"},
    ),  # checksum errado
    ("PUT", "/api/v1/medidores/0/cliente", {"cliente": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"}),
    ("PUT", "/api/v1/medidores/-1/cliente", {"cliente": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"}),
    ("PUT", "/api/v1/medidores/1/versao-firmware", {"versaoFirmware": 0}),
    ("POST", "/api/v1/medidores/1/violacao/regularizar", {"motivo": "   "}),
    ("POST", "/api/v1/medidores/1/violacao/regularizar", {"motivo": "r" * 281}),
    ("POST", "/api/v1/cobrancas/1/cancelar", {"motivo": ""}),
    (
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": 1, "indiceLeituraInicial": -1, "indiceLeituraFinal": 1, "vencimento": 4_000_000_000},
    ),
    (
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": 1, "indiceLeituraInicial": 0, "indiceLeituraFinal": 2**256, "vencimento": 4_000_000_000},
    ),
    (
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": 0, "indiceLeituraInicial": 0, "indiceLeituraFinal": 1, "vencimento": 4_000_000_000},
    ),
    (
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": 1, "indiceLeituraInicial": "um", "indiceLeituraFinal": 1, "vencimento": 4_000_000_000},
    ),
    ("POST", "/api/v1/cobrancas", {"idMedidor": 1, "indiceLeituraInicial": 0, "indiceLeituraFinal": 1}),
]


@pytest.mark.parametrize(
    ("metodo", "caminho", "corpo"),
    PEDIDOS_INVALIDOS,
    ids=[f"{m} {p} #{i}" for i, (m, p, _) in enumerate(PEDIDOS_INVALIDOS)],
)
def test_entrada_invalida_e_recusada_antes_de_existir_operacao(
    cliente_chain: TestClient, novo_usuario: NovoUsuario, banco: Banco, metodo: str, caminho: str, corpo: dict[str, Any]
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    resposta = administrador.enviar(metodo, caminho, corpo)
    assert resposta.status_code == 422, resposta.text
    assert resposta.json()["erro"]["codigo"] == "erro_validacao"
    assert linhas(banco, "SELECT count(*) AS n FROM operacoes_chain")[0].n == 0


def test_relayer_revogado_nao_opera_e_a_falha_aparece(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    assert administrador.enviar("POST", "/api/v1/medidores", CADASTRO).status_code == 201
    status = administrador.navegador.get("/api/v1/blockchain/estado").json()
    assert status["relayer"] == {"endereco": ambiente_chain.relayer.address, "autorizada": True, "isOwner": False}

    ambiente_chain.transacao_owner(ambiente_chain.contract.functions.revogarOperador(ambiente_chain.relayer.address))
    resposta = administrador.enviar("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "DEMO-002"})
    assert resposta.status_code == 503
    assert resposta.json()["erro"]["codigo"] == "relayer_nao_autorizado"
    assert resposta.json()["erro"]["detalhes"]["erroContrato"] == "ApenasOperador"
    assert administrador.navegador.get("/api/v1/blockchain/estado").json()["relayer"]["autorizada"] is False
    assert administrador.navegador.get("/readyz").json()["verificacoes"]["relayer"] == "nao_autorizado"
    assert ambiente_chain.contract.functions.proximoIdMedidor().call() == 2  # o que já existia fica; nada novo entrou

    ambiente_chain.transacao_owner(ambiente_chain.contract.functions.autorizarOperador(ambiente_chain.relayer.address))
    assert (
        administrador.enviar("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "DEMO-002"}).status_code == 201
    )
    assert linhas(banco, "SELECT count(*) AS n FROM operacoes_chain WHERE estado = 'falhou'")[0].n == 1


def test_relayer_sem_saldo_responde_503_e_nada_fica_como_enviado(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    ambiente_chain.rpc("anvil_setBalance", ambiente_chain.relayer.address, "0x0")
    resposta = administrador.enviar("POST", "/api/v1/medidores", CADASTRO)
    assert (resposta.status_code, resposta.json()["erro"]["codigo"]) == (503, "relayer_sem_saldo")
    falhou = linhas(
        banco, "SELECT estado, codigo_erro, hash_transacao, transacao_assinada, nonce FROM operacoes_chain"
    )[0]
    # O nó recusou o envio: a transação nunca existiu na rede, então nada dela fica gravado.
    assert tuple(falhou) == ("falhou", "saldo_insuficiente", None, None, None)
    ambiente_chain.rpc("anvil_setBalance", ambiente_chain.relayer.address, hex(10**19))
    assert (
        administrador.enviar("POST", "/api/v1/medidores", CADASTRO).status_code == 201
    )  # mesmos bytes de antes, agora aceitos


def test_sem_recibo_fica_desconhecida_e_reconcilia_sem_reenviar(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    ambiente_chain.set_automine(False)
    chave = uuid.uuid4().hex

    pending = administrador.enviar("POST", "/api/v1/medidores", CADASTRO, chave=chave)
    assert pending.status_code == 202
    corpo = pending.json()
    assert corpo["estado"] == "desconhecida"
    assert corpo["hashTransacao"]
    assert corpo["resultado"] is None
    nonce_pool = ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address, "pending")

    de_novo = administrador.enviar("POST", "/api/v1/medidores", CADASTRO, chave=chave)  # nada de segunda transação
    assert de_novo.status_code == 202
    assert de_novo.json()["id"] == corpo["id"]
    assert ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address, "pending") == nonce_pool

    ambiente_chain.minerar()
    pronta = administrador.navegador.get(f"/api/v1/operacoes/{corpo['id']}")
    assert pronta.status_code == 200
    assert pronta.json()["estado"] == "confirmada"
    assert pronta.json()["resultado"] == {"idMedidor": 1}
    assert administrador.enviar("POST", "/api/v1/medidores", CADASTRO, chave=chave).status_code == 200
    kinds = [
        linha.tipo_evento
        for linha in linhas(
            banco, "SELECT tipo_evento FROM eventos_auditoria WHERE tipo_evento LIKE 'operacao.%' ORDER BY id"
        )
    ]
    assert kinds == ["operacao.enviada", "operacao.desconhecida", "operacao.confirmada"]


def test_transacao_esquecida_pelo_no_e_reenviada_com_os_mesmos_bytes(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, relogio: RelogioFalso
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    ambiente_chain.set_automine(False)
    corpo = administrador.enviar("POST", "/api/v1/medidores", CADASTRO).json()
    ambiente_chain.rpc("anvil_dropTransaction", corpo["hashTransacao"])
    assert (
        ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address, "pending") == corpo["nonce"]
    )  # sumiu do nó

    relogio.avancar(seconds=10)  # passou do tempo de reenvio (5 s), não do limite (60 s)
    ainda = administrador.navegador.get(f"/api/v1/operacoes/{corpo['id']}").json()
    assert ainda["estado"] == "desconhecida"
    assert ainda["hashTransacao"] == corpo["hashTransacao"]
    assert (
        ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address, "pending") == corpo["nonce"] + 1
    )  # voltou

    ambiente_chain.minerar()
    final = administrador.navegador.get(f"/api/v1/operacoes/{corpo['id']}").json()
    assert final["estado"] == "confirmada"
    assert final["hashTransacao"] == corpo["hashTransacao"]
    assert ambiente_chain.contract.functions.proximoIdMedidor().call() == 2  # um medidor só: mesmos bytes, sem duplicar


def test_transacao_perdida_falha_depois_do_limite_e_aceita_nova_chave(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, relogio: RelogioFalso
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    ambiente_chain.set_automine(False)
    chave = uuid.uuid4().hex
    corpo = administrador.enviar("POST", "/api/v1/medidores", CADASTRO, chave=chave).json()
    ambiente_chain.rpc("anvil_dropTransaction", corpo["hashTransacao"])

    relogio.avancar(seconds=61)
    lost = administrador.navegador.get(f"/api/v1/operacoes/{corpo['id']}").json()
    assert (lost["estado"], lost["codigoErro"]) == ("falhou", "descartada")
    repeticao = administrador.enviar("POST", "/api/v1/medidores", CADASTRO, chave=chave)
    assert (repeticao.status_code, repeticao.json()["erro"]["detalhes"]["motivo"]) == (409, "descartada")

    ambiente_chain.set_automine(True)
    assert administrador.enviar("POST", "/api/v1/medidores", CADASTRO).status_code == 201  # nova chave, nova tentativa


def test_operacoes_de_chain_recriada_nao_ficam_pendentes(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, banco: Banco
) -> None:
    administrador = Ator(cliente_chain, novo_usuario)
    ambiente_chain.set_automine(False)
    corpo = administrador.enviar("POST", "/api/v1/medidores", CADASTRO).json()
    executar(banco, "UPDATE operacoes_chain SET epoca_chain = 'outra-cadeia' WHERE id = :id", id=corpo["id"])
    pronta = administrador.navegador.get(f"/api/v1/operacoes/{corpo['id']}").json()
    assert (pronta["estado"], pronta["codigoErro"]) == ("falhou", "chain_reiniciada")


def test_pedidos_simultaneos_recebem_nonces_distintos_e_consecutivos(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario
) -> None:
    atores = [Ator(cliente_chain, novo_usuario) for _ in range(4)]
    inicio = ambiente_chain.w3.eth.get_transaction_count(ambiente_chain.relayer.address)
    barrier, resultados = threading.Barrier(len(atores)), []

    def disparar(index: int, ator: Ator) -> None:
        barrier.wait()
        resultados.append(ator.enviar("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": f"PAR-{index}"}))

    threads = [threading.Thread(target=disparar, args=(index, ator)) for index, ator in enumerate(atores)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(resposta.status_code for resposta in resultados) == [201] * 4
    assert sorted(resposta.json()["nonce"] for resposta in resultados) == list(range(inicio, inicio + 4))
    assert ambiente_chain.contract.functions.proximoIdMedidor().call() == 5


def test_so_saem_transacoes_assinadas_e_metodos_permitidos(
    cliente_chain: TestClient,
    configuracao_chain: Configuracao,
    ambiente_chain: AmbienteChain,
    novo_usuario: NovoUsuario,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    used: list[str] = []
    original = ProvedorHttpProtegido.make_request

    def spy(self: ProvedorHttpProtegido, metodo: Any, parametros: Any) -> Any:
        used.append(str(metodo))
        return original(self, metodo, parametros)

    monkeypatch.setattr(ProvedorHttpProtegido, "make_request", spy)
    # O web3 monta a cadeia de requisições na primeira chamada; um cliente novo nasce depois do espião.
    cliente_chain.app.state.chain = ClienteChain(configuracao_chain, carregar_abi(configuracao_chain.caminho_abi))
    administrador = Ator(cliente_chain, novo_usuario)
    _cobravel(administrador, ambiente_chain, "DEMO-001", ambiente_chain.clientes[0])
    administrador.navegador.get("/api/v1/blockchain/estado")
    administrador.navegador.get("/readyz")

    assert "eth_sendRawTransaction" in used
    assert set(used) <= METODOS_RPC_PERMITIDOS
    assert not {"eth_sendTransaction", "eth_accounts", "eth_sign"} & set(used)
    assert not [metodo for metodo in used if metodo.startswith(("anvil_", "evm_", "hardhat_"))]


def test_cada_perfil_so_executa_as_proprias_operacoes(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario
) -> None:
    funcionario, gerente, administrador = (
        Ator(cliente_chain, novo_usuario, perfil)
        for perfil in (Perfil.FUNCIONARIO, Perfil.GERENTE, Perfil.ADMINISTRADOR)
    )
    id_medidor = _cobravel(
        funcionario, ambiente_chain, "DEMO-001", ambiente_chain.clientes[0]
    )  # cadastro, cliente e leituras
    vencimento = ambiente_chain.agora() + DIA
    cobranca = funcionario.enviar(
        "POST",
        "/api/v1/cobrancas",
        {"idMedidor": id_medidor, "indiceLeituraInicial": 0, "indiceLeituraFinal": 1, "vencimento": vencimento},
    )
    assert cobranca.status_code == 201  # o funcionário fatura
    id_cobranca = cobranca.json()["resultado"]["idCobranca"]

    forbidden = [
        funcionario.enviar("POST", f"/api/v1/cobrancas/{id_cobranca}/cancelar", {"motivo": "errado"}),
        funcionario.enviar("POST", f"/api/v1/medidores/{id_medidor}/desativar"),
        funcionario.enviar("POST", f"/api/v1/medidores/{id_medidor}/violacao/regularizar", {"motivo": "OS"}),
        funcionario.enviar(
            "POST", f"/api/v1/medidores/{id_medidor}/troca-cliente", {"cliente": ambiente_chain.clientes[1]}
        ),
        funcionario.enviar("PUT", f"/api/v1/medidores/{id_medidor}/versao-firmware", {"versaoFirmware": 10200}),
    ]
    assert [resposta.status_code for resposta in forbidden] == [403] * 5
    assert ambiente_chain.contract.functions.getCobranca(id_cobranca).call()[14] is False  # a cobrança segue ativa

    assert (
        gerente.enviar("POST", f"/api/v1/cobrancas/{id_cobranca}/cancelar", {"motivo": "tarifa errada"}).status_code
        == 201
    )
    assert ambiente_chain.contract.functions.getCobranca(id_cobranca).call()[14] is True
    assert administrador.enviar("POST", f"/api/v1/medidores/{id_medidor}/desativar").status_code == 201
    assert gerente.enviar("POST", f"/api/v1/medidores/{id_medidor}/ativar").status_code == 201


def test_troca_de_cliente_passa_pelo_aviso_publico(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario
) -> None:
    gerente = Ator(cliente_chain, novo_usuario, Perfil.GERENTE)
    id_medidor = _cadastrar(gerente, ambiente_chain, "DEMO-001", cliente=ambiente_chain.clientes[0])

    proposed = gerente.enviar(
        "POST", f"/api/v1/medidores/{id_medidor}/troca-cliente", {"cliente": ambiente_chain.clientes[1]}
    )
    assert proposed.status_code == 201
    early = gerente.enviar("POST", f"/api/v1/medidores/{id_medidor}/troca-cliente/aplicar")
    assert (early.status_code, early.json()["erro"]["detalhes"]["erroContrato"]) == (
        409,
        "AvisoTrocaClienteEmCurso",
    )

    ambiente_chain.increase_time(7 * DIA + 1)
    assert gerente.enviar("POST", f"/api/v1/medidores/{id_medidor}/troca-cliente/aplicar").status_code == 201
    assert ambiente_chain.contract.functions.clienteDoMedidor(id_medidor).call() == ambiente_chain.clientes[1]

    assert (
        gerente.enviar(
            "POST", f"/api/v1/medidores/{id_medidor}/troca-cliente", {"cliente": ambiente_chain.clientes[2]}
        ).status_code
        == 201
    )
    assert gerente.enviar("DELETE", f"/api/v1/medidores/{id_medidor}/troca-cliente").status_code == 201
    assert ambiente_chain.contract.functions.getTrocaCliente(id_medidor).call()[0] == "0x" + "0" * 40


def test_violacao_e_regularizada_com_motivo_no_evento_publico(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario
) -> None:
    gerente = Ator(cliente_chain, novo_usuario, Perfil.GERENTE)
    id_medidor = _cadastrar(gerente, ambiente_chain, "DEMO-001", cliente=ambiente_chain.clientes[0])
    ambiente_chain.registrar_leitura(id_medidor, 100, violacao=True)
    assert ambiente_chain.contract.functions.getMedidor(id_medidor).call()[7] is True

    regularizada = gerente.enviar(
        "POST", f"/api/v1/medidores/{id_medidor}/violacao/regularizar", {"motivo": "OS 4521: vistoria concluída"}
    )
    assert regularizada.status_code == 201
    assert ambiente_chain.contract.functions.getMedidor(id_medidor).call()[7] is False
    recibo = ambiente_chain.w3.eth.get_transaction_receipt(regularizada.json()["hashTransacao"])
    evento = ambiente_chain.contract.events.ViolacaoRegularizada().process_receipt(recibo)[0]["args"]
    assert evento["motivo"] == "OS 4521: vistoria concluída"


def test_historico_de_operacoes_mostra_so_o_que_cada_um_pode_ver(
    cliente_chain: TestClient, ambiente_chain: AmbienteChain, novo_usuario: NovoUsuario, relogio: RelogioFalso
) -> None:
    funcionario, outro, gerente = (
        Ator(cliente_chain, novo_usuario, perfil) for perfil in (Perfil.FUNCIONARIO, Perfil.FUNCIONARIO, Perfil.GERENTE)
    )
    minerar = funcionario.enviar("POST", "/api/v1/medidores", CADASTRO).json()
    relogio.avancar(seconds=1)  # o relógio da API é de teste: sem avançar, as duas operações teriam o mesmo instante
    theirs = outro.enviar("POST", "/api/v1/medidores", {**CADASTRO, "idDispositivo": "OUTRO-1"}).json()

    own = funcionario.navegador.get("/api/v1/operacoes").json()
    assert [item["id"] for item in own] == [minerar["id"]]
    assert funcionario.navegador.get(f"/api/v1/operacoes/{minerar['id']}").status_code == 200
    assert funcionario.navegador.get(f"/api/v1/operacoes/{theirs['id']}").status_code == 404  # não revela que existe

    tudo = gerente.navegador.get("/api/v1/operacoes").json()
    assert {item["id"] for item in tudo} == {minerar["id"], theirs["id"]}
    assert tudo[0]["id"] == theirs["id"]  # mais recente primeiro
    assert [
        item["id"]
        for item in gerente.navegador.get("/api/v1/operacoes", params={"solicitadoPor": str(outro.account.id)}).json()
    ] == [theirs["id"]]
    assert gerente.navegador.get("/api/v1/operacoes", params={"tipo": "criar_cobranca"}).json() == []
    assert (
        gerente.navegador.get("/api/v1/operacoes", params={"estado": "confirmada", "limite": 1}).json()[0]["id"]
        == theirs["id"]
    )
    assert gerente.navegador.get("/api/v1/operacoes", params={"limite": 0}).status_code == 422
    assert gerente.navegador.get(f"/api/v1/operacoes/{uuid.uuid4()}").status_code == 404
    assert "rawTransaction" not in gerente.navegador.get("/api/v1/operacoes").text
