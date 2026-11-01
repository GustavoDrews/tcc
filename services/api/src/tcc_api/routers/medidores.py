"""Operações sobre medidores e clientes, executadas pelo relayer. Cada rota tem a sua permissão (matriz em docs)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, Response

from tcc_api.chain.codificacao import texto_para_bytes32
from tcc_api.dependencias import ChaveIdempotencia, ContextoAutenticacao, SessaoBanco, exigir_permissao
from tcc_api.esquemas import (
    LIMITE_UINT,
    OperacaoSaida,
    PedidoCliente,
    PedidoMotivo,
    PedidoRegistrarMedidor,
    PedidoVersaoFirmware,
)
from tcc_api.modelos import TipoOperacao
from tcc_api.security.rbac import Permissao
from tcc_api.services.operacoes import ESPECIFICACOES, executar

router = APIRouter(prefix="/api/v1", tags=["medidores"])
IdMedidor = Annotated[int, Path(ge=1, lt=LIMITE_UINT)]


def _por(permissao: Permissao) -> object:
    return Depends(exigir_permissao(permissao))


@router.post("/medidores", response_model=OperacaoSaida, status_code=201)
def registrar_medidor(
    corpo: PedidoRegistrarMedidor,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.MEDIDORES_REGISTRAR)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`registrarMedidor`. A resposta traz o `idMedidor` criado em `resultado` quando confirmada."""
    argumentos = [
        texto_para_bytes32(corpo.id_dispositivo),
        texto_para_bytes32(corpo.identidade_dispositivo),
        corpo.versao_firmware,
    ]
    return executar(
        requisicao,
        resposta,
        db,
        autenticado,
        ESPECIFICACOES[TipoOperacao.REGISTRAR_MEDIDOR],
        argumentos,
        corpo.model_dump(by_alias=True),
        chave,
    )


@router.put("/medidores/{id_medidor}/cliente", response_model=OperacaoSaida, status_code=201)
def set_cliente(
    id_medidor: IdMedidor,
    corpo: PedidoCliente,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.CLIENTE_ASSOCIAR)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`setClienteMedidor`: associa o primeiro cliente (com cliente diferente já associado, o contrato recusa)."""
    parametros = {"idMedidor": id_medidor, **corpo.model_dump(by_alias=True)}
    return executar(
        requisicao,
        resposta,
        db,
        autenticado,
        ESPECIFICACOES[TipoOperacao.SET_CLIENTE_MEDIDOR],
        [id_medidor, corpo.cliente],
        parametros,
        chave,
    )


@router.put("/medidores/{id_medidor}/versao-firmware", response_model=OperacaoSaida, status_code=201)
def set_versao_firmware(
    id_medidor: IdMedidor,
    corpo: PedidoVersaoFirmware,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.MEDIDORES_DEFINIR_VERSAO_FIRMWARE)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`setVersaoFirmware`: corrige a versão do cadastro, que é só informativa (não atualiza nada no dispositivo)."""
    parametros = {"idMedidor": id_medidor, **corpo.model_dump(by_alias=True)}
    espec = ESPECIFICACOES[TipoOperacao.SET_VERSAO_FIRMWARE]
    return executar(
        requisicao, resposta, db, autenticado, espec, [id_medidor, corpo.versao_firmware], parametros, chave
    )


@router.post("/medidores/{id_medidor}/ativar", response_model=OperacaoSaida, status_code=201)
def ativar_medidor(
    id_medidor: IdMedidor,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.MEDIDORES_DEFINIR_ATIVO)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`ativarMedidor`: volta a aceitar leituras. Não religa o fornecimento de energia."""
    espec = ESPECIFICACOES[TipoOperacao.ATIVAR_MEDIDOR]
    return executar(requisicao, resposta, db, autenticado, espec, [id_medidor], {"idMedidor": id_medidor}, chave)


@router.post("/medidores/{id_medidor}/desativar", response_model=OperacaoSaida, status_code=201)
def desativar_medidor(
    id_medidor: IdMedidor,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.MEDIDORES_DEFINIR_ATIVO)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`desativarMedidor`: o contrato deixa de aceitar leituras. não corta o fornecimento (sem relé nem atuador)."""
    espec = ESPECIFICACOES[TipoOperacao.DESATIVAR_MEDIDOR]
    return executar(requisicao, resposta, db, autenticado, espec, [id_medidor], {"idMedidor": id_medidor}, chave)


@router.post("/medidores/{id_medidor}/violacao/regularizar", response_model=OperacaoSaida, status_code=201)
def regularizar_violacao(
    id_medidor: IdMedidor,
    corpo: PedidoMotivo,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.VIOLACAO_REGULARIZAR)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`regularizarViolacao`: regulariza a violação depois da vistoria; o motivo vai para o evento público."""
    parametros = {"idMedidor": id_medidor, **corpo.model_dump(by_alias=True)}
    return executar(
        requisicao,
        resposta,
        db,
        autenticado,
        ESPECIFICACOES[TipoOperacao.REGULARIZAR_VIOLACAO],
        [id_medidor, corpo.motivo],
        parametros,
        chave,
    )


@router.post("/medidores/{id_medidor}/troca-cliente", response_model=OperacaoSaida, status_code=201)
def propor_troca_cliente(
    id_medidor: IdMedidor,
    corpo: PedidoCliente,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.CLIENTE_TROCAR)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`proporClienteMedidor`: abre o aviso público de 7 dias (ou o cliente atual aceita antes)."""
    parametros = {"idMedidor": id_medidor, **corpo.model_dump(by_alias=True)}
    espec = ESPECIFICACOES[TipoOperacao.PROPOR_CLIENTE_MEDIDOR]
    return executar(requisicao, resposta, db, autenticado, espec, [id_medidor, corpo.cliente], parametros, chave)


@router.delete("/medidores/{id_medidor}/troca-cliente", response_model=OperacaoSaida, status_code=201)
def cancelar_troca_cliente(
    id_medidor: IdMedidor,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.CLIENTE_TROCAR)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`cancelarTrocaCliente`: retira a troca pendente."""
    espec = ESPECIFICACOES[TipoOperacao.CANCELAR_TROCA_CLIENTE]
    return executar(requisicao, resposta, db, autenticado, espec, [id_medidor], {"idMedidor": id_medidor}, chave)


@router.post("/medidores/{id_medidor}/troca-cliente/aplicar", response_model=OperacaoSaida, status_code=201)
def aplicar_troca_cliente(
    id_medidor: IdMedidor,
    requisicao: Request,
    resposta: Response,
    db: SessaoBanco,
    autenticado: Annotated[ContextoAutenticacao, _por(Permissao.CLIENTE_TROCAR)],
    chave: ChaveIdempotencia,
) -> OperacaoSaida:
    """`aplicarTrocaCliente`: vale depois do aviso (o contrato confere o prazo)."""
    espec = ESPECIFICACOES[TipoOperacao.APLICAR_TROCA_CLIENTE]
    return executar(requisicao, resposta, db, autenticado, espec, [id_medidor], {"idMedidor": id_medidor}, chave)
