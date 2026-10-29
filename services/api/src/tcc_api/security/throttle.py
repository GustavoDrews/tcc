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

from tcc_api.config import Settings
from tcc_api.models import RateLimitHit

UNKNOWN_IP = "unknown"


def _bucket(label: str, *parts: str) -> str:
    # O nome de usuário nunca é gravado em claro: quem digita a senha no campo errado não a deixa no banco.
    digest = hashlib.sha256("\x1f".join((label, *parts)).encode()).hexdigest()
    return f"{label}:{digest[:40]}"


class LoginThrottle:
    def __init__(self, settings: Settings) -> None:
        self._window = timedelta(minutes=settings.login_window_minutes)
        self._pair_max = settings.login_pair_max_failures
        self._ip_max = settings.login_ip_max_failures

    @property
    def window_seconds(self) -> int:
        return int(self._window.total_seconds())

    def _count(self, db: Session, bucket: str, now: datetime) -> int:
        since = now - self._window
        return (
            db.scalar(
                select(func.count())
                .select_from(RateLimitHit)
                .where(RateLimitHit.bucket == bucket, RateLimitHit.hit_at > since)
            )
            or 0
        )

    # -- login: por par usuário+IP e por IP ---------------------------------------------------------------------------
    def is_login_blocked(self, db: Session, now: datetime, username: str, ip: str | None) -> bool:
        ip = ip or UNKNOWN_IP
        return (
            self._count(db, _bucket("login-pair", username, ip), now) >= self._pair_max
            or self._count(db, _bucket("login-ip", ip), now) >= self._ip_max
        )

    def record_login_failure(self, db: Session, now: datetime, username: str, ip: str | None) -> None:
        ip = ip or UNKNOWN_IP
        db.add(RateLimitHit(bucket=_bucket("login-pair", username, ip), hit_at=now))
        db.add(RateLimitHit(bucket=_bucket("login-ip", ip), hit_at=now))
        # Limpeza oportunista: o papel de aplicação tem DELETE nesta tabela.
        db.execute(delete(RateLimitHit).where(RateLimitHit.hit_at < now - 2 * self._window))

    # -- troca de senha com sessão aberta: por usuário --------------------------------------------------------------
    def is_password_check_blocked(self, db: Session, now: datetime, user_id: uuid.UUID) -> bool:
        return self._count(db, _bucket("password-user", str(user_id)), now) >= self._pair_max

    def record_password_failure(self, db: Session, now: datetime, user_id: uuid.UUID) -> None:
        db.add(RateLimitHit(bucket=_bucket("password-user", str(user_id)), hit_at=now))
