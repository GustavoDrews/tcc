"""Registro de transações de governança assinadas pelo owner (tarifa e operadores).

A API não executa nada aqui: o administrador assina no navegador, informa o hash, e este serviço só confere a
evidência na cadeia e guarda quem informou. O registro prova quem informou a transação, não quem controla a
chave do owner.
"""

from __future__ import annotations

import uuid

from fastapi import Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.auditoria import adicionar_auditoria
from tcc_api.chain.cliente import ChainIndisponivel, ClienteChain
from tcc_api.chain.evidencia import ErroEvidencia, verificar_transacao_governanca
from tcc_api.dependencias import ContextoAutenticacao, agora_de
from tcc_api.erros import ErroApi
from tcc_api.esquemas import OperacaoSaida
from tcc_api.modelos import EstadoOperacao, OperacaoChain, ResultadoAuditoria, Usuario
from tcc_api.services.operacoes import hash_pedido_de, para_saida

_CODIGO_HTTP = {
    "transacao_nao_confirmada": 409,
    "transacao_falhou": 422,
    "transacao_nao_e_do_owner": 422,
    "transacao_nao_suportada": 422,
}


def confirmar_transacao(
    requisicao: Request, resposta: Response, db: Session, autenticado: ContextoAutenticacao, hash_transacao: str
) -> OperacaoSaida:
    chain: ClienteChain | None = getattr(requisicao.app.state, "chain", None)
    if chain is None:
        raise ErroApi(503, "chain_indisponivel", "A conexão com a rede não está configurada.")
    hash_transacao = hash_transacao.lower()

    ja_existe = db.scalar(select(OperacaoChain).where(OperacaoChain.hash_transacao == hash_transacao))
    if ja_existe is not None:  # a mesma transação nunca é registrada duas vezes
        resposta.status_code = 200
        return para_saida(ja_existe, _nome_usuario(db, ja_existe.solicitado_por))

    try:
        evidencia = verificar_transacao_governanca(chain, hash_transacao)
        epoca = chain.epoca()
    except ErroEvidencia as erro:
        raise ErroApi(_CODIGO_HTTP.get(erro.code, 422), erro.code, erro.message) from erro
    except ChainIndisponivel as erro:
        raise ErroApi(503, "chain_indisponivel", "O nó da rede não respondeu. Tente novamente.") from erro

    agora = agora_de(requisicao)
    operacao = OperacaoChain(
        id=uuid.uuid4(),
        tipo=evidencia.tipo,
        estado=EstadoOperacao.CONFIRMADA,
        solicitado_por=autenticado.usuario.id,
        chave_idempotencia=f"gov-{hash_transacao}",
        hash_pedido=hash_pedido_de(evidencia.tipo, evidencia.parametros),
        parametros=evidencia.parametros,
        epoca_chain=epoca,
        endereco_assinante=evidencia.assinante,
        hash_transacao=hash_transacao,
        numero_bloco=evidencia.numero_bloco,
        criado_em=agora,
        atualizado_em=agora,
        confirmado_em=agora,
    )
    db.add(operacao)
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="governanca.confirmada",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="operacao",
        id_alvo=str(operacao.id),
        detalhes={
            "tipo_operacao": evidencia.tipo.value,
            "id_operacao": str(operacao.id),
            "hash_transacao": hash_transacao,
        },
    )
    try:
        db.commit()
    except IntegrityError:  # outro administrador registrou a mesma transação neste instante
        db.rollback()
        encontrado = db.scalar(select(OperacaoChain).where(OperacaoChain.hash_transacao == hash_transacao))
        if encontrado is None:
            raise
        resposta.status_code = 200
        return para_saida(encontrado, _nome_usuario(db, encontrado.solicitado_por))
    resposta.status_code = 201
    return para_saida(operacao, autenticado.usuario.usuario)


def _nome_usuario(db: Session, id_usuario: uuid.UUID) -> str:
    usuario = db.get(Usuario, id_usuario)
    return usuario.usuario if usuario else "?"
