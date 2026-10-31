"""Evidência de uma transação de governança assinada pelo owner no navegador.

O administrador informa o hash; a API não confia nele: confere no nó que a transação foi minerada com sucesso, que
foi enviada pelo owner ao contrato, que a função é de governança e que o evento esperado foi emitido com os mesmos
argumentos. A chave do owner nunca passa por aqui.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from eth_utils.address import is_same_address

from tcc_api.chain.cliente import ClienteChain
from tcc_api.modelos import TipoOperacao

# função -> (tipo da operação, evento que prova o efeito, argumento da função, argumento do evento)
FUNCOES_GOVERNANCA: dict[str, tuple[TipoOperacao, str, str, str]] = {
    "setTarifa": (TipoOperacao.SET_TARIFA, "TarifaAtualizada", "weiPorWh", "weiPorWh"),
    "autorizarOperador": (TipoOperacao.AUTORIZAR_OPERADOR, "OperadorAutorizado", "operador", "operador"),
    "revogarOperador": (TipoOperacao.REVOGAR_OPERADOR, "OperadorRevogado", "operador", "operador"),
}


class ErroEvidencia(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class EvidenciaGovernanca:
    tipo: TipoOperacao
    parametros: dict[str, Any]
    numero_bloco: int
    assinante: str


def _igual(left: Any, right: Any) -> bool:
    if isinstance(left, str) and isinstance(right, str) and left.startswith("0x") and right.startswith("0x"):
        return bool(is_same_address(left, right))
    return bool(left == right)


def verificar_transacao_governanca(chain: ClienteChain, hash_transacao: str) -> EvidenciaGovernanca:
    transacao = chain.transacao(hash_transacao)
    recibo = chain.recibo(hash_transacao)
    if transacao is None or recibo is None:
        raise ErroEvidencia("transacao_nao_confirmada", "Transação não encontrada ou ainda não confirmada.")
    if recibo["status"] != 1:
        raise ErroEvidencia("transacao_falhou", "A transação foi revertida e não teve efeito.")
    alvo = transacao["to"]
    if alvo is None or not is_same_address(alvo, chain.endereco):
        raise ErroEvidencia("transacao_nao_suportada", "A transação não é uma chamada ao contrato do registro.")
    owner = chain.owner()
    if not is_same_address(transacao["from"], owner):
        raise ErroEvidencia(
            "transacao_nao_e_do_owner", "A transação não foi enviada pela carteira do owner do contrato."
        )

    try:
        funcao, argumentos = chain.contract.decode_function_input(transacao["input"])
    except Exception as erro:
        raise ErroEvidencia("transacao_nao_suportada", "Não foi possível identificar a função chamada.") from erro
    espec = FUNCOES_GOVERNANCA.get(funcao.fn_name)
    if espec is None:
        raise ErroEvidencia("transacao_nao_suportada", "Só tarifa e autorização de operadores são registradas aqui.")
    tipo, nome_evento, argumento_funcao, argumento_evento = espec

    value = argumentos[argumento_funcao]
    if not any(_igual(evento.get(argumento_evento), value) for evento in chain.eventos(recibo, nome_evento)):
        raise ErroEvidencia("transacao_nao_suportada", "O efeito esperado não aparece nos eventos da transação.")

    parametros: dict[str, Any] = (
        {"weiPorWh": str(value)} if tipo == TipoOperacao.SET_TARIFA else {"endereco": str(value)}
    )
    return EvidenciaGovernanca(
        tipo=tipo, parametros=parametros, numero_bloco=int(recibo["blockNumber"]), assinante=str(owner)
    )
