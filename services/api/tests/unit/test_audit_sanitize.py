"""Auditoria: só chaves permitidas e valores simples chegam ao banco."""

from __future__ import annotations

import uuid

from tcc_api.audit import ALLOWED_DETAIL_KEYS, sanitize_details, username_hash


def test_secret_looking_keys_are_dropped() -> None:
    clean = sanitize_details(
        {
            "password": "hunter2",
            "token": "abc",
            "cookie": "x",
            "private_key": "0xaa",
            "authorization": "Bearer x",
            "reason": "ok",
        }
    )
    assert clean == {"reason": "ok"}


def test_only_simple_values_survive() -> None:
    clean = sanitize_details(
        {"reason": "x" * 500, "sessions_revoked": 3, "meter_id": None, "path": ["a", "b"], "method": {"nested": "dict"}}
    )
    assert clean["reason"] == "x" * 200
    assert clean["sessions_revoked"] == 3
    assert clean["meter_id"] is None
    assert "path" not in clean
    assert "method" not in clean


def test_uuid_values_become_strings() -> None:
    value = uuid.uuid4()
    assert sanitize_details({"session_id": value}) == {"session_id": str(value)}


def test_empty_input() -> None:
    assert sanitize_details(None) == {}
    assert sanitize_details({}) == {}


def test_allowed_keys_do_not_include_anything_secret_like() -> None:
    forbidden = ("password", "senha", "token", "secret", "cookie", "csrf", "key", "authorization")
    assert not [key for key in ALLOWED_DETAIL_KEYS if any(word in key for word in forbidden)]


def test_username_hash_is_short_stable_and_not_the_name() -> None:
    assert username_hash("alice") == username_hash("alice")
    assert username_hash("alice") != username_hash("bob")
    assert "alice" not in username_hash("alice")
    assert len(username_hash("alice")) == 16
