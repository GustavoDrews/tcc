"""Operações on-chain pedidas pelos funcionários. As regras de negócio ficam no contrato; aqui só garanto que nada
se perde nem duplica. A chave de idempotência identifica o pedido. Sob uma trava do PostgreSQL leio o nonce, assino e
gravo a transação assinada antes de enviar: se a API cair no meio, reenviar os mesmos bytes é seguro, reassinar
duplicaria. Fora da trava espero o recibo; sem recibo no prazo, a operação fica desconhecida.
"""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from fastapi import Request, Response
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.auditoria import adicionar_auditoria
from tcc_api.chain.cliente import (
    ChainIndisponivel,
    ClienteChain,
    ContratoReverteu,
    RpcRecusou,
    SaldoInsuficiente,
)
from tcc_api.chain.relayer import Relayer
from tcc_api.dependencias import ContextoAutenticacao, agora_de
from tcc_api.erros import ErroApi
from tcc_api.esquemas import OperacaoSaida
from tcc_api.modelos import EstadoOperacao, OperacaoChain, ResultadoAuditoria, TipoOperacao, Usuario
from tcc_api.security.rbac import Permissao

logger = logging.getLogger("tcc_api.operacoes")

# Trava consultiva: só um pedido por vez lê o nonce, assina, grava e envia.
CHAVE_TRAVA_RELAYER = 7_101_002


@dataclass(frozen=True)
class EspecificacaoOperacao:
    tipo: TipoOperacao
    funcao: str
    permissao: Permissao
    # Evento que traz o identificador criado (idMedidor, idCobranca) e o nome do campo na resposta.
    evento_resultado: str | None = None
    chave_resultado: str | None = None


ESPECIFICACOES: dict[TipoOperacao, EspecificacaoOperacao] = {
    espec.tipo: espec
    for espec in (
        EspecificacaoOperacao(
            TipoOperacao.REGISTRAR_MEDIDOR,
            "registrarMedidor",
            Permissao.MEDIDORES_REGISTRAR,
            "MedidorRegistrado",
            "idMedidor",
        ),
        EspecificacaoOperacao(TipoOperacao.SET_CLIENTE_MEDIDOR, "setClienteMedidor", Permissao.CLIENTE_ASSOCIAR),
        EspecificacaoOperacao(TipoOperacao.PROPOR_CLIENTE_MEDIDOR, "proporClienteMedidor", Permissao.CLIENTE_TROCAR),
        EspecificacaoOperacao(TipoOperacao.APLICAR_TROCA_CLIENTE, "aplicarTrocaCliente", Permissao.CLIENTE_TROCAR),
        EspecificacaoOperacao(TipoOperacao.CANCELAR_TROCA_CLIENTE, "cancelarTrocaCliente", Permissao.CLIENTE_TROCAR),
        EspecificacaoOperacao(TipoOperacao.ATIVAR_MEDIDOR, "ativarMedidor", Permissao.MEDIDORES_DEFINIR_ATIVO),
        EspecificacaoOperacao(TipoOperacao.DESATIVAR_MEDIDOR, "desativarMedidor", Permissao.MEDIDORES_DEFINIR_ATIVO),
        EspecificacaoOperacao(
            TipoOperacao.SET_VERSAO_FIRMWARE, "setVersaoFirmware", Permissao.MEDIDORES_DEFINIR_VERSAO_FIRMWARE
        ),
        EspecificacaoOperacao(TipoOperacao.REGULARIZAR_VIOLACAO, "regularizarViolacao", Permissao.VIOLACAO_REGULARIZAR),
        EspecificacaoOperacao(
            TipoOperacao.CRIAR_COBRANCA, "criarCobranca", Permissao.COBRANCAS_CRIAR, "CobrancaCriada", "idCobranca"
        ),
        EspecificacaoOperacao(TipoOperacao.CANCELAR_COBRANCA, "cancelarCobranca", Permissao.COBRANCAS_CANCELAR),
    )
}

# Erro do contrato -> código HTTP. Conflito com o estado atual = 409; dado inválido = 422; inexistente = 404.
CODIGO_HTTP_ERRO_CONTRATO: dict[str, int] = {
    **dict.fromkeys(("MedidorInvalido", "CobrancaInexistente"), 404),
    **dict.fromkeys(
        (
            "DispositivoJaRegistrado",
            "CobrancaJaExiste",
            "CobrancaJaPaga",
            "CobrancaJaCancelada",
            "TrocaClienteExigeAviso",
            "SemTrocaClientePendente",
            "AvisoTrocaClienteEmCurso",
            "ClienteNaoAssociado",
            "LeiturasAntesDoCliente",
            "ConsumoZero",
            "ContadorEnergiaDiminuiu",
            "MedidorInativo",
            "ViolacaoNaoDetectada",
        ),
        409,
    ),
    **dict.fromkeys(
        (
            "ValorZero",
            "EnderecoZero",
            "PeriodoCobrancaInvalido",
            "VencimentoInvalido",
            "ValorCobrancaExcedido",
            "TarifaNaoDefinida",
            "MotivoCancelamentoVazio",
            "MotivoRegularizacaoVazio",
        ),
        422,
    ),
    # Problema de operação (a conta da API não está autorizada ou o contrato está pausado), não do usuário.
    **dict.fromkeys(("ApenasOperador", "ApenasOwner", "ContratoPausado"), 503),
}
_ESTADOS_ABERTOS = (EstadoOperacao.PENDENTE, EstadoOperacao.ENVIADA, EstadoOperacao.DESCONHECIDA)


@contextmanager
def trava_relayer(engine: Engine) -> Iterator[None]:
    """Trava de transação do PostgreSQL: some quando o bloco termina, dá certo ou erro, e quando a conexão cai."""
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(:chave)"), {"chave": CHAVE_TRAVA_RELAYER})
        yield


def hash_pedido_de(tipo: TipoOperacao, parametros: dict[str, Any]) -> bytes:
    canonical = json.dumps({"tipo": tipo.value, "parametros": parametros}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).digest()


def _tocar(operacao: OperacaoChain, agora: datetime) -> None:
    operacao.atualizado_em = agora


def _auditar(
    db: Session, requisicao: Request, operacao: OperacaoChain, tipo_evento: str, resultado: ResultadoAuditoria
) -> None:
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento=tipo_evento,
        resultado=resultado,
        id_usuario_ator=operacao.solicitado_por,
        tipo_alvo="operacao",
        id_alvo=str(operacao.id),
        detalhes={
            "tipo_operacao": operacao.tipo.value,
            "id_operacao": str(operacao.id),
            "hash_transacao": operacao.hash_transacao,
            "motivo": operacao.codigo_erro,
        },
    )


def _falhar(
    db: Session,
    requisicao: Request,
    operacao: OperacaoChain,
    code: str,
    *,
    erro_contrato: str | None = None,
    message: str | None = None,
) -> None:
    operacao.estado = EstadoOperacao.FALHOU
    operacao.codigo_erro = code
    operacao.mensagem_erro = (message or "")[:300] or None
    if erro_contrato:
        operacao.resultado = {"erroContrato": erro_contrato}
    _tocar(operacao, agora_de(requisicao))
    _auditar(db, requisicao, operacao, "operacao.falhou", ResultadoAuditoria.FALHA)
    db.commit()


def _falhar_sem_envio(
    db: Session, requisicao: Request, operacao: OperacaoChain, code: str, *, message: str | None = None
) -> None:
    """O nó recusou o envio: a transação nunca existiu na rede, então hash, bytes e nonce não entram na história."""
    operacao.hash_transacao = None
    operacao.transacao_assinada = None
    operacao.nonce = None
    _falhar(db, requisicao, operacao, code, message=message)


def _confirmar(db: Session, requisicao: Request, chain: ClienteChain, operacao: OperacaoChain, recibo: Any) -> None:
    agora = agora_de(requisicao)
    if recibo["status"] == 1:
        espec = ESPECIFICACOES.get(operacao.tipo)
        resultado: dict[str, Any] | None = None
        if espec and espec.evento_resultado and espec.chave_resultado:
            eventos = chain.eventos(recibo, espec.evento_resultado)
            if eventos:
                resultado = {espec.chave_resultado: int(eventos[0][espec.chave_resultado])}
        operacao.estado = EstadoOperacao.CONFIRMADA
        operacao.numero_bloco = int(recibo["blockNumber"])
        operacao.confirmado_em = agora
        operacao.resultado = resultado
        operacao.codigo_erro = None
        _tocar(operacao, agora)
        _auditar(db, requisicao, operacao, "operacao.confirmada", ResultadoAuditoria.SUCESSO)
    else:
        operacao.estado = EstadoOperacao.FALHOU
        operacao.numero_bloco = int(recibo["blockNumber"])
        operacao.codigo_erro = "reverteu"
        _tocar(operacao, agora)
        _auditar(db, requisicao, operacao, "operacao.falhou", ResultadoAuditoria.FALHA)
    db.commit()


def _marcar_desconhecida(db: Session, requisicao: Request, operacao: OperacaoChain) -> None:
    if operacao.estado != EstadoOperacao.DESCONHECIDA:
        operacao.estado = EstadoOperacao.DESCONHECIDA
        _tocar(operacao, agora_de(requisicao))
        _auditar(db, requisicao, operacao, "operacao.desconhecida", ResultadoAuditoria.FALHA)
        db.commit()


def _componentes(requisicao: Request) -> tuple[ClienteChain, Relayer]:
    chain: ClienteChain | None = getattr(requisicao.app.state, "chain", None)
    relayer: Relayer | None = getattr(requisicao.app.state, "relayer", None)
    if chain is None or relayer is None:
        raise ErroApi(503, "relayer_nao_configurado", "A conta operacional da API não está configurada.")
    return chain, relayer


def _enviar_assinada(
    db: Session, requisicao: Request, chain: ClienteChain, operacao: OperacaoChain, bruto: bytes
) -> bool:
    """Envia os bytes já gravados. Devolve False se a operação falhou de forma definitiva."""
    try:
        chain.enviar_bruta(bruto)
    except SaldoInsuficiente:
        _falhar_sem_envio(
            db, requisicao, operacao, "saldo_insuficiente", message="A conta operacional não tem saldo para o gás."
        )
        return False
    except RpcRecusou as erro:
        texto_ = erro.message.lower()
        if "already known" in texto_ or "known transaction" in texto_ or "already imported" in texto_:
            return True  # o nó já tem esta transação: seguir e esperar o recibo
        code = "conflito_nonce" if "nonce too low" in texto_ else "rpc_recusou"
        _falhar_sem_envio(db, requisicao, operacao, code, message=erro.message)
        return False
    except ChainIndisponivel:
        logger.warning("envio da operação %s sem resposta do nó; ficará como desconhecida", operacao.id)
    return True


def _submeter(
    requisicao: Request, db: Session, operacao: OperacaoChain, espec: EspecificacaoOperacao, argumentos: list[Any]
) -> None:
    """Simula, assina, grava e envia, sob a trava. Deixa a operação `pendente` se o nó estiver fora antes do envio."""
    chain, relayer = _componentes(requisicao)
    configuracao = requisicao.app.state.configuracao
    try:
        with trava_relayer(requisicao.app.state.engine):
            try:
                chain.simular(espec.funcao, argumentos, relayer.endereco)
                nonce = chain.nonce_pendente(relayer.endereco)
                assinada = chain.sign(espec.funcao, argumentos, relayer.account, nonce)
            except ContratoReverteu as erro:
                _falhar(db, requisicao, operacao, "simulacao_reverteu", erro_contrato=erro.name, message=erro.data)
                return
            except SaldoInsuficiente:
                _falhar(
                    db,
                    requisicao,
                    operacao,
                    "saldo_insuficiente",
                    message="A conta operacional não tem saldo para o gás.",
                )
                return
            operacao.endereco_assinante = relayer.endereco
            operacao.nonce = assinada.nonce
            operacao.transacao_assinada = assinada.bruto
            operacao.hash_transacao = assinada.hash
            operacao.estado = EstadoOperacao.ENVIADA
            _tocar(operacao, agora_de(requisicao))
            _auditar(db, requisicao, operacao, "operacao.enviada", ResultadoAuditoria.SUCESSO)
            db.commit()  # grava antes de enviar
            if not _enviar_assinada(db, requisicao, chain, operacao, assinada.bruto):
                return
    except ChainIndisponivel as erro:
        raise ErroApi(503, "chain_indisponivel", "O nó da rede não respondeu. Tente novamente.") from erro

    recibo = None
    try:
        recibo = chain.esperar_recibo(
            operacao.hash_transacao or "",
            timeout=configuracao.recibo_prazo_segundos,
            intervalo=configuracao.recibo_intervalo_segundos,
        )
    except ChainIndisponivel:
        recibo = None
    if recibo is None:
        _marcar_desconhecida(db, requisicao, operacao)
    else:
        _confirmar(db, requisicao, chain, operacao, recibo)


def atualizar_operacao(requisicao: Request, db: Session, operacao: OperacaoChain) -> OperacaoChain:
    """Reconcilia uma operação em aberto com a cadeia (lido ao consultar; nunca reenvia uma NOVA transação)."""
    if operacao.estado not in _ESTADOS_ABERTOS:
        return operacao
    chain, _ = _componentes(requisicao)
    configuracao = requisicao.app.state.configuracao
    agora = agora_de(requisicao)
    try:
        if operacao.epoca_chain != chain.epoca():
            _falhar(db, requisicao, operacao, "chain_reiniciada", message="A cadeia foi recriada depois deste pedido.")
            return operacao
        idade = agora - operacao.atualizado_em
        if operacao.hash_transacao is None:
            if idade > timedelta(seconds=configuracao.descartar_operacao_apos_segundos):
                _falhar(db, requisicao, operacao, "abandonada", message="O pedido não chegou a ser enviado.")
            return operacao
        recibo = chain.recibo(operacao.hash_transacao)
        if recibo is not None:
            _confirmar(db, requisicao, chain, operacao, recibo)
        elif chain.transacao(operacao.hash_transacao) is not None:
            _marcar_desconhecida(db, requisicao, operacao)  # no nó, ainda não minerada
        elif idade > timedelta(seconds=configuracao.descartar_operacao_apos_segundos):
            _falhar(db, requisicao, operacao, "descartada", message="A transação não foi encontrada na rede.")
        else:
            _marcar_desconhecida(db, requisicao, operacao)
            if operacao.transacao_assinada and idade > timedelta(seconds=configuracao.reenviar_apos_segundos):
                _enviar_assinada(
                    db, requisicao, chain, operacao, bytes(operacao.transacao_assinada)
                )  # mesmos bytes: seguro
    except ChainIndisponivel:
        pass  # sem resposta do nó: fica como está e a próxima consulta tenta de novo
    return operacao


def _existente(db: Session, id_usuario: uuid.UUID, chave: str) -> OperacaoChain | None:
    return db.scalar(
        select(OperacaoChain).where(
            OperacaoChain.solicitado_por == id_usuario, OperacaoChain.chave_idempotencia == chave
        )
    )


def _repetir(
    requisicao: Request,
    db: Session,
    existente: OperacaoChain,
    hash_pedido: bytes,
    espec: EspecificacaoOperacao,
    argumentos: list[Any],
) -> OperacaoChain:
    if bytes(existente.hash_pedido) != hash_pedido:
        raise ErroApi(409, "conflito_idempotencia", "Esta chave de idempotência já foi usada com outro pedido.")
    if existente.estado == EstadoOperacao.PENDENTE and existente.hash_transacao is None:
        _submeter(requisicao, db, existente, espec, argumentos)  # retomar o que não chegou a ser assinado
        return existente
    return atualizar_operacao(requisicao, db, existente)


def erro_falha(operacao: OperacaoChain) -> ErroApi:
    erro_contrato = (operacao.resultado or {}).get("erroContrato")
    detalhes: dict[str, Any] = {"idOperacao": str(operacao.id)}
    if operacao.codigo_erro in {"simulacao_reverteu", "reverteu"}:
        status = CODIGO_HTTP_ERRO_CONTRATO.get(erro_contrato or "", 422)
        detalhes["erroContrato"] = erro_contrato
        if erro_contrato in {"ApenasOperador", "ApenasOwner"}:
            return ErroApi(
                503,
                "relayer_nao_autorizado",
                "A conta operacional da API não está autorizada no contrato.",
                detalhes=detalhes,
            )
        return ErroApi(status, "contrato_reverteu", "A operação não foi aceita pelo contrato.", detalhes=detalhes)
    if operacao.codigo_erro == "saldo_insuficiente":
        return ErroApi(
            503, "relayer_sem_saldo", "A conta operacional da API está sem saldo para o gás.", detalhes=detalhes
        )
    detalhes["motivo"] = operacao.codigo_erro
    return ErroApi(
        409,
        "operacao_falhou",
        "A operação não foi concluída. Se necessário, repita com uma nova chave.",
        detalhes=detalhes,
    )


def para_saida(operacao: OperacaoChain, nome_usuario: str) -> OperacaoSaida:
    return OperacaoSaida(
        id=operacao.id,
        tipo=operacao.tipo,
        estado=operacao.estado,
        solicitado_por=operacao.solicitado_por,
        usuario_solicitante=nome_usuario,
        parametros=operacao.parametros,
        endereco_assinante=operacao.endereco_assinante,
        nonce=operacao.nonce,
        hash_transacao=operacao.hash_transacao,
        numero_bloco=operacao.numero_bloco,
        resultado=operacao.resultado,
        codigo_erro=operacao.codigo_erro,
        mensagem_erro=operacao.mensagem_erro,
        criado_em=operacao.criado_em,
        atualizado_em=operacao.atualizado_em,
        confirmado_em=operacao.confirmado_em,
    )


def executar(
    requisicao: Request,
    resposta: Response,
    db: Session,
    autenticado: ContextoAutenticacao,
    espec: EspecificacaoOperacao,
    argumentos: list[Any],
    parametros: dict[str, Any],
    chave: str,
) -> OperacaoSaida:
    """Ponto único dos endpoints de escrita: devolve a operação (201 confirmada, 202 em andamento) ou o erro."""
    chain, _ = _componentes(requisicao)
    hash_pedido = hash_pedido_de(espec.tipo, parametros)
    existente = _existente(db, autenticado.usuario.id, chave)
    repetida = existente is not None
    try:
        epoca = chain.epoca()
    except ChainIndisponivel as erro:
        raise ErroApi(503, "chain_indisponivel", "O nó da rede não respondeu. Tente novamente.") from erro

    if existente is not None:
        operacao = _repetir(requisicao, db, existente, hash_pedido, espec, argumentos)
    else:
        operacao = OperacaoChain(
            id=uuid.uuid4(),
            tipo=espec.tipo,
            estado=EstadoOperacao.PENDENTE,
            solicitado_por=autenticado.usuario.id,
            chave_idempotencia=chave,
            hash_pedido=hash_pedido,
            parametros=parametros,
            epoca_chain=epoca,
            criado_em=agora_de(requisicao),
            atualizado_em=agora_de(requisicao),
        )
        db.add(operacao)
        try:
            db.commit()
        except IntegrityError:  # o mesmo pedido chegou duas vezes ao mesmo tempo
            db.rollback()
            encontrado = _existente(db, autenticado.usuario.id, chave)
            if encontrado is None:
                raise
            repetida = True
            operacao = _repetir(requisicao, db, encontrado, hash_pedido, espec, argumentos)
        else:
            _submeter(requisicao, db, operacao, espec, argumentos)

    if operacao.estado == EstadoOperacao.FALHOU:
        raise erro_falha(operacao)
    resposta.status_code = (
        201
        if operacao.estado == EstadoOperacao.CONFIRMADA and not repetida
        else (200 if operacao.estado == EstadoOperacao.CONFIRMADA else 202)
    )
    return para_saida(operacao, autenticado.usuario.usuario)


# -- consulta ------------------------------------------------------------------------------------------------------
def listar_operacoes(
    db: Session,
    autenticado: ContextoAutenticacao,
    *,
    tipo: TipoOperacao | None,
    estado: EstadoOperacao | None,
    solicitado_por: uuid.UUID | None,
    antes: datetime | None,
    limite: int,
) -> list[OperacaoSaida]:
    consulta = (
        select(OperacaoChain, Usuario.usuario)
        .join(Usuario, Usuario.id == OperacaoChain.solicitado_por)
        .order_by(OperacaoChain.criado_em.desc(), OperacaoChain.id.desc())
        .limit(limite)
    )
    if Permissao.OPERACOES_LER_TODAS not in autenticado.permissoes:
        consulta = consulta.where(OperacaoChain.solicitado_por == autenticado.usuario.id)  # só as próprias
    elif solicitado_por is not None:
        consulta = consulta.where(OperacaoChain.solicitado_por == solicitado_por)
    if tipo is not None:
        consulta = consulta.where(OperacaoChain.tipo == tipo)
    if estado is not None:
        consulta = consulta.where(OperacaoChain.estado == estado)
    if antes is not None:
        consulta = consulta.where(OperacaoChain.criado_em < antes)
    return [para_saida(operacao, nome_usuario) for operacao, nome_usuario in db.execute(consulta).all()]


def get_operacao(
    requisicao: Request, db: Session, autenticado: ContextoAutenticacao, id_operacao: uuid.UUID
) -> OperacaoSaida:
    encontrado = db.execute(
        select(OperacaoChain, Usuario.usuario)
        .join(Usuario, Usuario.id == OperacaoChain.solicitado_por)
        .where(OperacaoChain.id == id_operacao)
    ).one_or_none()
    # Quem só vê as próprias recebe 404 para a dos outros: não revela que ela existe.
    if encontrado is None or (
        Permissao.OPERACOES_LER_TODAS not in autenticado.permissoes
        and encontrado[0].solicitado_por != autenticado.usuario.id
    ):
        raise ErroApi(404, "nao_encontrado", "Operação não encontrada.")
    operacao, nome_usuario = encontrado
    return para_saida(atualizar_operacao(requisicao, db, operacao), nome_usuario)
