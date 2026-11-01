"""Coerência entre as operações da API e o desenho de acesso do contrato."""

from __future__ import annotations

import pytest

from tcc_api.chain.abi import carregar_abi, has_funcao, seletores_erro
from tcc_api.config import CAMINHO_ABI_PADRAO
from tcc_api.modelos import TipoOperacao
from tcc_api.security.rbac import Permissao
from tcc_api.services.operacoes import CODIGO_HTTP_ERRO_CONTRATO, ESPECIFICACOES, erro_falha, hash_pedido_de

ABI = carregar_abi(CAMINHO_ABI_PADRAO)
# Funções que continuam SÓ do owner no contrato (docs/contrato-inteligente.md): a API jamais deve tentar chamá-las.
SO_DO_OWNER = {
    "pause",
    "unpause",
    "autorizarOracle",
    "revogarOracle",
    "autorizarOperador",
    "revogarOperador",
    "setIdentidadeDispositivo",
    "setTarifa",
}
# Erros que nenhuma operação do relayer consegue provocar (pertencem ao Oracle, ao pagamento ou à governança).
FORA_DO_ALCANCE_DO_RELAYER = {
    "OracleNaoAutorizado",
    "SequenciaNaoCrescente",
    "TimestampInvalido",
    "FatorPotenciaInvalido",
    "HashDadosDivergente",
    "ViolacaoJaDetectada",
    "DispositivoJaProvisionado",
    "ChavePublicaJaRegistrada",
    "NaoClienteDaCobranca",
    "ValorPagamentoIncorreto",
    "TransferenciaPagamentoFalhou",
    "NaoClienteDoMedidor",
    "PropostaAlterada",
}


def test_toda_funcao_do_relayer_existe_no_contrato_e_nenhuma_e_do_owner() -> None:
    functions = {espec.funcao for espec in ESPECIFICACOES.values()}
    assert all(has_funcao(ABI, name) for name in functions)
    assert not functions & SO_DO_OWNER, functions & SO_DO_OWNER


def test_conjunto_do_relayer_e_exatamente_o_documentado() -> None:
    assert {espec.funcao for espec in ESPECIFICACOES.values()} == {
        "registrarMedidor",
        "ativarMedidor",
        "desativarMedidor",
        "regularizarViolacao",
        "setVersaoFirmware",
        "setClienteMedidor",
        "proporClienteMedidor",
        "cancelarTrocaCliente",
        "aplicarTrocaCliente",
        "criarCobranca",
        "cancelarCobranca",
    }
    governanca = {TipoOperacao.SET_TARIFA, TipoOperacao.AUTORIZAR_OPERADOR, TipoOperacao.REVOGAR_OPERADOR}
    assert set(ESPECIFICACOES) == set(TipoOperacao) - governanca
    assert all(espec.tipo == tipo for tipo, espec in ESPECIFICACOES.items())


def test_permissao_de_cada_operacao_bate_com_a_matriz() -> None:
    por_funcao = {espec.funcao: espec.permissao for espec in ESPECIFICACOES.values()}
    assert por_funcao["registrarMedidor"] == Permissao.MEDIDORES_REGISTRAR
    assert por_funcao["setClienteMedidor"] == Permissao.CLIENTE_ASSOCIAR
    assert por_funcao["criarCobranca"] == Permissao.COBRANCAS_CRIAR
    assert por_funcao["cancelarCobranca"] == Permissao.COBRANCAS_CANCELAR
    assert por_funcao["regularizarViolacao"] == Permissao.VIOLACAO_REGULARIZAR
    assert por_funcao["setVersaoFirmware"] == Permissao.MEDIDORES_DEFINIR_VERSAO_FIRMWARE
    assert {por_funcao[name] for name in ("ativarMedidor", "desativarMedidor")} == {Permissao.MEDIDORES_DEFINIR_ATIVO}
    assert {por_funcao[name] for name in ("proporClienteMedidor", "cancelarTrocaCliente", "aplicarTrocaCliente")} == {
        Permissao.CLIENTE_TROCAR
    }


def test_todo_erro_do_contrato_tem_codigo_http_ou_nao_chega_ao_relayer() -> None:
    nomes = set(seletores_erro(ABI).values())
    sem_mapa = nomes - set(CODIGO_HTTP_ERRO_CONTRATO) - FORA_DO_ALCANCE_DO_RELAYER
    assert not sem_mapa, f"erros do contrato sem decisão de HTTP (mapeie ou justifique): {sorted(sem_mapa)}"
    assert set(CODIGO_HTTP_ERRO_CONTRATO) <= nomes  # nada mapeado para um erro que não existe mais


def test_hash_do_pedido_e_estavel_e_sensivel() -> None:
    tipo = TipoOperacao.CRIAR_COBRANCA
    um = hash_pedido_de(tipo, {"a": 1, "b": 2})
    assert hash_pedido_de(tipo, {"b": 2, "a": 1}) == um
    assert hash_pedido_de(tipo, {"a": 1, "b": 3}) != um
    assert hash_pedido_de(TipoOperacao.CANCELAR_COBRANCA, {"a": 1, "b": 2}) != um
    assert len(um) == 32


class _Failed:
    def __init__(self, code: str, erro_contrato: str | None) -> None:
        self.id = "00000000-0000-0000-0000-000000000000"
        self.codigo_erro = code
        self.resultado = {"erroContrato": erro_contrato} if erro_contrato else None


@pytest.mark.parametrize(
    ("code", "erro_contrato", "status", "codigo_erro"),
    [
        ("simulacao_reverteu", "DispositivoJaRegistrado", 409, "contrato_reverteu"),
        ("simulacao_reverteu", "MedidorInvalido", 404, "contrato_reverteu"),
        ("simulacao_reverteu", "ValorZero", 422, "contrato_reverteu"),
        ("simulacao_reverteu", "UmErroNovoQueNinguemMapeou", 422, "contrato_reverteu"),
        ("simulacao_reverteu", "ApenasOperador", 503, "relayer_nao_autorizado"),
        ("reverteu", "ApenasOwner", 503, "relayer_nao_autorizado"),
        ("saldo_insuficiente", None, 503, "relayer_sem_saldo"),
        ("descartada", None, 409, "operacao_falhou"),
        ("chain_reiniciada", None, 409, "operacao_falhou"),
    ],
)
def test_mapa_de_falhas(code: str, erro_contrato: str | None, status: int, codigo_erro: str) -> None:
    erro = erro_falha(_Failed(code, erro_contrato))  # type: ignore[arg-type]
    assert (erro.status_code, erro.code) == (status, codigo_erro)
    assert erro.detalhes is not None
    assert "idOperacao" in erro.detalhes
