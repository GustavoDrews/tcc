"""Carteiras de operador. O cadastro guarda só endereço e rótulo; quem está autorizado vem sempre do contrato."""

from __future__ import annotations

from eth_utils.address import is_same_address
from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from tcc_api.auditoria import adicionar_auditoria
from tcc_api.chain.cliente import ChainIndisponivel, ClienteChain
from tcc_api.chain.relayer import Relayer
from tcc_api.dependencias import ContextoAutenticacao, agora_de
from tcc_api.erros import ErroApi
from tcc_api.esquemas import CarteiraNova, CarteiraSaida
from tcc_api.modelos import Carteira, ResultadoAuditoria


def _chain(requisicao: Request) -> tuple[ClienteChain, Relayer | None]:
    chain: ClienteChain | None = getattr(requisicao.app.state, "chain", None)
    if chain is None:
        raise ErroApi(503, "chain_indisponivel", "A conexão com a rede não está configurada.")
    return chain, getattr(requisicao.app.state, "relayer", None)


def _saida(carteira: Carteira, *, autorizada: bool, relayer: Relayer | None) -> CarteiraSaida:
    return CarteiraSaida(
        id=carteira.id,
        endereco=carteira.endereco,
        rotulo=carteira.rotulo,
        criado_por=carteira.criado_por,
        criado_em=carteira.criado_em,
        autorizada=autorizada,
        is_relayer=bool(relayer and is_same_address(relayer.endereco, carteira.endereco)),
    )


def listar_carteiras(requisicao: Request, db: Session) -> list[CarteiraSaida]:
    chain, relayer = _chain(requisicao)
    carteiras = db.scalars(select(Carteira).order_by(Carteira.criado_em, Carteira.rotulo)).all()
    try:
        return [
            _saida(carteira, autorizada=chain.is_operador(carteira.endereco), relayer=relayer) for carteira in carteiras
        ]
    except ChainIndisponivel as erro:
        raise ErroApi(503, "chain_indisponivel", "O nó da rede não respondeu. Tente novamente.") from erro


def registrar_carteira(
    requisicao: Request, db: Session, autenticado: ContextoAutenticacao, corpo: CarteiraNova
) -> CarteiraSaida:
    chain, relayer = _chain(requisicao)
    try:
        if chain.is_owner(corpo.endereco):
            raise ErroApi(422, "owner_implicito", "O owner já é operador implícito: não precisa ser cadastrado.")
        autorizada = chain.is_operador(corpo.endereco)
    except ChainIndisponivel as erro:
        raise ErroApi(503, "chain_indisponivel", "O nó da rede não respondeu. Tente novamente.") from erro

    carteira = Carteira(
        endereco=corpo.endereco, rotulo=corpo.rotulo, criado_por=autenticado.usuario.id, criado_em=agora_de(requisicao)
    )
    db.add(carteira)
    try:
        db.flush()
    except IntegrityError as erro:
        db.rollback()
        raise ErroApi(409, "carteira_existente", "Esta carteira já está cadastrada.") from erro
    adicionar_auditoria(
        db,
        requisicao,
        tipo_evento="carteira.registrada",
        resultado=ResultadoAuditoria.SUCESSO,
        id_usuario_ator=autenticado.usuario.id,
        tipo_alvo="carteira",
        id_alvo=str(carteira.id),
        detalhes={"endereco": corpo.endereco},
    )
    db.commit()
    return _saida(carteira, autorizada=autorizada, relayer=relayer)
