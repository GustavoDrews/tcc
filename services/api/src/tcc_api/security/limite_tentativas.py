"""Limite de tentativas de login (e de troca de senha), com janela deslizante guardada no PostgreSQL.

Os limites são por par usuário+IP e por IP, nunca um bloqueio duro da conta: assim quem só conhece o nome de
usuário de um administrador não consegue deixá-lo de fora. Usuários que não existem contam do mesmo jeito.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from tcc_api.config import Configuracao
from tcc_api.modelos import TentativaLimitada

IP_DESCONHECIDO = "desconhecido"


def _chave(rotulo: str, *parts: str) -> str:
    # O nome de usuário nunca é gravado em claro: quem digita a senha no campo errado não a deixa no banco.
    digest = hashlib.sha256("\x1f".join((rotulo, *parts)).encode()).hexdigest()
    return f"{rotulo}:{digest[:40]}"


class LimiteLogin:
    def __init__(self, configuracao: Configuracao) -> None:
        self._janela = timedelta(minutes=configuracao.login_janela_minutos)
        self._max_par = configuracao.login_max_falhas_par
        self._max_ip = configuracao.login_max_falhas_ip

    @property
    def janela_segundos(self) -> int:
        return int(self._janela.total_seconds())

    def _contar(self, db: Session, chave: str, agora: datetime) -> int:
        desde = agora - self._janela
        return (
            db.scalar(
                select(func.count())
                .select_from(TentativaLimitada)
                .where(TentativaLimitada.chave == chave, TentativaLimitada.ocorrida_em > desde)
            )
            or 0
        )

    # -- login: por par usuário+IP e por IP ---------------------------------------------------------------------------
    def is_login_bloqueado(self, db: Session, agora: datetime, nome_usuario: str, ip: str | None) -> bool:
        ip = ip or IP_DESCONHECIDO
        return (
            self._contar(db, _chave("login-par", nome_usuario, ip), agora) >= self._max_par
            or self._contar(db, _chave("login-ip", ip), agora) >= self._max_ip
        )

    def registrar_falha_login(self, db: Session, agora: datetime, nome_usuario: str, ip: str | None) -> None:
        ip = ip or IP_DESCONHECIDO
        db.add(TentativaLimitada(chave=_chave("login-par", nome_usuario, ip), ocorrida_em=agora))
        db.add(TentativaLimitada(chave=_chave("login-ip", ip), ocorrida_em=agora))
        # Limpeza oportunista: o papel de aplicação tem DELETE nesta tabela.
        db.execute(delete(TentativaLimitada).where(TentativaLimitada.ocorrida_em < agora - 2 * self._janela))

    # -- troca de senha com sessão aberta: por usuário --------------------------------------------------------------
    def is_troca_senha_bloqueada(self, db: Session, agora: datetime, id_usuario: uuid.UUID) -> bool:
        return self._contar(db, _chave("senha-usuario", str(id_usuario)), agora) >= self._max_par

    def registrar_falha_senha(self, db: Session, agora: datetime, id_usuario: uuid.UUID) -> None:
        db.add(TentativaLimitada(chave=_chave("senha-usuario", str(id_usuario)), ocorrida_em=agora))
