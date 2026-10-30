"""Corpos de requisição e resposta (JSON em camelCase, como o restante do projeto).

Requisições rejeitam campos desconhecidos: um `role` enviado no corpo onde não é esperado vira 422, não é ignorado.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from pydantic.alias_generators import to_camel

from tcc_api.chain.encoding import DEVICE_ID_PATTERN, text_to_bytes32
from tcc_api.evm import checksum_address
from tcc_api.models import OperationKind, OperationState, Role


class ResponseModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)


class RequestModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class LoginRequest(RequestModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class ChangePasswordRequest(RequestModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=1, max_length=256)


class UserOut(ResponseModel):
    id: uuid.UUID
    username: str
    display_name: str
    role: Role
    must_change_password: bool


class SessionOut(ResponseModel):
    user: UserOut
    permissions: list[str]
    csrf_token: str
    idle_expires_at: datetime
    absolute_expires_at: datetime


# -- Administração de usuários ---------------------------------------------------------------------------------------
USERNAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")


class UserCreate(RequestModel):
    username: str
    display_name: str = Field(min_length=1, max_length=120)
    role: Role

    @field_validator("username", mode="before")
    @classmethod
    def _normalize_username(cls, value: object) -> object:
        return value.strip().lower() if isinstance(value, str) else value

    @field_validator("username")
    @classmethod
    def _check_username(cls, value: str) -> str:
        if not USERNAME_PATTERN.match(value):
            raise ValueError("use 3 a 64 caracteres: letras minúsculas, dígitos, '.', '_' ou '-'")
        return value


class UserUpdate(RequestModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=120)
    role: Role | None = None

    @model_validator(mode="after")
    def _something_to_change(self) -> Self:
        if self.display_name is None and self.role is None:
            raise ValueError("informe displayName ou role")
        return self


class UserAdminOut(ResponseModel):
    id: uuid.UUID
    username: str
    display_name: str
    role: Role
    is_active: bool
    must_change_password: bool
    last_login_at: datetime | None
    created_at: datetime
    created_by: uuid.UUID | None
    deactivated_at: datetime | None


class UserCreated(ResponseModel):
    user: UserAdminOut
    temporary_password: str


class TemporaryPassword(ResponseModel):
    temporary_password: str


class SessionAdminOut(ResponseModel):
    id: uuid.UUID
    created_at: datetime
    last_seen_at: datetime
    idle_expires_at: datetime
    absolute_expires_at: datetime
    revoked_at: datetime | None
    revoked_reason: str | None
    ip: str | None
    user_agent: str | None


class SessionsRevoked(ResponseModel):
    revoked: int


class AuditEventOut(ResponseModel):
    id: int
    occurred_at: datetime
    actor_user_id: uuid.UUID | None
    event_type: str
    outcome: str
    target_type: str | None
    target_id: str | None
    request_id: str | None
    ip: str | None
    user_agent: str | None
    details: dict[str, Any]


# -- Operações on-chain (relayer) -------------------------------------------------------------------------------------
UINT_LIMIT = 2**256


EvmAddress = Annotated[str, AfterValidator(checksum_address)]
UnsignedInt = Annotated[int, Field(ge=0, lt=UINT_LIMIT)]
PositiveInt = Annotated[int, Field(ge=1, lt=UINT_LIMIT)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=280)]


class RegisterMeterRequest(RequestModel):
    device_id: str
    device_identity: str
    # major * 10000 + minor * 100 + patch; só informativa (o contrato exige apenas valor diferente de zero).
    firmware_version: Annotated[int, Field(ge=1, le=99_999_999)]

    @field_validator("device_id")
    @classmethod
    def _check_device_id(cls, value: str) -> str:
        if not DEVICE_ID_PATTERN.match(value):
            raise ValueError("use 1 a 32 caracteres: letras, dígitos, '.', '_' ou '-', começando por letra ou dígito")
        return value

    @field_validator("device_identity")
    @classmethod
    def _check_device_identity(cls, value: str) -> str:
        value = value.strip()
        try:
            text_to_bytes32(value)
        except ValueError as error:
            raise ValueError(str(error)) from error
        return value


class CustomerRequest(RequestModel):
    customer: EvmAddress


class FirmwareVersionRequest(RequestModel):
    firmware_version: Annotated[int, Field(ge=1, le=99_999_999)]


class ReasonRequest(RequestModel):
    reason: Reason


class CreateBillRequest(RequestModel):
    meter_id: PositiveInt
    start_reading_index: UnsignedInt
    end_reading_index: UnsignedInt
    due_date: PositiveInt


class OperationOut(ResponseModel):
    id: uuid.UUID
    kind: OperationKind
    state: OperationState
    requested_by: uuid.UUID
    requested_by_username: str
    params: dict[str, Any]
    signer_address: str | None
    nonce: int | None
    tx_hash: str | None
    block_number: int | None
    result: dict[str, Any] | None
    error_code: str | None
    error_message: str | None
    created_at: datetime
    updated_at: datetime
    confirmed_at: datetime | None


# -- Carteiras de operador e governança --------------------------------------------------------------------------------
class WalletCreate(RequestModel):
    address: EvmAddress
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class WalletOut(ResponseModel):
    id: uuid.UUID
    address: str
    label: str
    created_by: uuid.UUID
    created_at: datetime
    # Lidos do contrato a cada consulta (a autorização vale na cadeia, não neste cadastro).
    authorized: bool
    is_relayer: bool


class GovernanceConfirm(RequestModel):
    tx_hash: Annotated[str, Field(pattern=r"^0x[0-9a-fA-F]{64}$")]


class RelayerStatus(ResponseModel):
    address: str | None
    authorized: bool
    is_owner: bool


class ChainStatus(ResponseModel):
    chain_id: int
    registry_address: str
    owner: str
    paused: bool
    tariff_wei_per_wh: str
    relayer: RelayerStatus
