# -*- coding: utf-8 -*-
"""最小鉴权：单用户口令 + HMAC 短期令牌。

口令与密钥只从环境变量读取，默认鉴权开启；`SMART_HOME_AUTH=off` 仅供本机测试。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time

TOKEN_TTL = 8 * 3600
_RUNTIME_SECRET = secrets.token_hex(32)
_HASH_ITERATIONS = 200_000


def auth_required() -> bool:
    return os.environ.get("SMART_HOME_AUTH", "on").strip().lower() not in (
        "off", "0", "false", "no")


def configured() -> bool:
    return bool(os.environ.get("SMART_HOME_PASSWORD_HASH")
                or os.environ.get("SMART_HOME_PASSWORD"))


def _secret() -> str:
    return os.environ.get("SMART_HOME_SECRET") or _RUNTIME_SECRET


def hash_password(password: str, iterations: int = _HASH_ITERATIONS) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def verify_password(password: str) -> bool:
    if not isinstance(password, str) or not password:
        return False
    encoded = os.environ.get("SMART_HOME_PASSWORD_HASH")
    if encoded:
        try:
            algorithm, iterations, salt_hex, digest_hex = encoded.split("$")
            if algorithm != "pbkdf2_sha256":
                return False
            digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                                         bytes.fromhex(salt_hex), int(iterations))
            return hmac.compare_digest(digest.hex(), digest_hex)
        except (ValueError, TypeError):
            return False
    plain = os.environ.get("SMART_HOME_PASSWORD")
    return bool(plain) and hmac.compare_digest(password, plain)


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def create_token(ttl: int = TOKEN_TTL, now: int | None = None) -> tuple[str, int]:
    issued = int(now if now is not None else time.time())
    payload = {"sub": "owner", "iat": issued, "exp": issued + ttl}
    body = _b64encode(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode())
    signature = _b64encode(hmac.new(_secret().encode(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{signature}", payload["exp"]


def verify_token(token: str | None) -> dict | None:
    if not token or token.count(".") != 1:
        return None
    body, signature = token.split(".", 1)
    expected = _b64encode(hmac.new(_secret().encode(), body.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(signature, expected):
        return None
    try:
        payload = json.loads(_b64decode(body).decode("utf-8"))
    except (ValueError, TypeError):
        return None
    if not isinstance(payload, dict) or int(payload.get("exp", 0)) < int(time.time()):
        return None
    return payload


def is_authorized(authorization: str | None) -> bool:
    if not authorization:
        return False
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer":
        return False
    return verify_token(token.strip()) is not None
