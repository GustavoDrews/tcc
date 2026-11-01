"""Autenticação dos funcionários: login, sair, quem sou eu e troca da própria senha."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response, status

from tcc_api.dependencias import AutenticacaoAtual, SessaoBanco
from tcc_api.esquemas import PedidoLogin, PedidoTrocaSenha, SessaoSaida
from tcc_api.services import autenticacao as servico_autenticacao

router = APIRouter(prefix="/api/v1/autenticacao", tags=["autenticacao"])


@router.post("/entrar", response_model=SessaoSaida)
def entrar(corpo: PedidoLogin, requisicao: Request, resposta: Response, db: SessaoBanco) -> SessaoSaida:
    """Pública (limitada por tentativas). Cria a sessão e entrega o cookie HttpOnly."""
    return servico_autenticacao.entrar(requisicao, resposta, db, corpo.usuario, corpo.senha)


@router.post("/sair", status_code=status.HTTP_204_NO_CONTENT)
def sair(requisicao: Request, resposta: Response, db: SessaoBanco, autenticado: AutenticacaoAtual) -> None:
    """Qualquer usuário autenticado: revoga a sessão atual."""
    servico_autenticacao.sair(requisicao, resposta, db, autenticado)


@router.get("/eu", response_model=SessaoSaida)
def eu(autenticado: AutenticacaoAtual) -> SessaoSaida:
    """Qualquer usuário autenticado: perfil, permissões e token CSRF da sessão."""
    return servico_autenticacao.sessao_saida(autenticado)


@router.post("/trocar-senha", status_code=status.HTTP_204_NO_CONTENT)
def trocar_senha(corpo: PedidoTrocaSenha, requisicao: Request, db: SessaoBanco, autenticado: AutenticacaoAtual) -> None:
    """Qualquer usuário autenticado (também com senha provisória): troca a própria senha; as outras sessões caem."""
    servico_autenticacao.trocar_senha(requisicao, db, autenticado, corpo.senha_atual, corpo.nova_senha)
