# -*- coding: utf-8 -*-
"""最小鉴权：数据库账号 + HMAC 短期令牌。

默认演示账号为 root / 123456，首次建库时写入 PBKDF2 哈希；
`SMART_HOME_AUTH=off` 仅供本机测试。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time

TOKEN_TTL = 8 * 3600
DEFAULT_USERNAME = "root"
DEFAULT_MEMBER_USERNAME = "user"
DEFAULT_PASSWORD = "123456"
_RUNTIME_SECRET = secrets.token_hex(32)
_HASH_ITERATIONS = 200_000

# 登录失败限速：同一来源 + 账号在窗口内失败达到上限后暂时锁定。
MAX_LOGIN_FAILURES = 5
LOGIN_WINDOW_SECONDS = 300
MIN_PASSWORD_LENGTH = 8
_WEAK_PASSWORDS = {"123456", "12345678", "123456789", "password", "admin123", "qwerty123"}

_login_lock = threading.Lock()
_login_failures: dict[str, list[float]] = {}


def _recent_failures(key: str, now: float) -> list[float]:
    cutoff = now - LOGIN_WINDOW_SECONDS
    entries = [t for t in _login_failures.get(key, []) if t > cutoff]
    if entries:
        _login_failures[key] = entries
    else:
        _login_failures.pop(key, None)
    return entries


def login_retry_after(key: str, now: float | None = None) -> int:
    """返回还需等待的秒数；0 表示当前允许尝试登录。"""
    current = time.time() if now is None else now
    with _login_lock:
        entries = _recent_failures(key, current)
        if len(entries) < MAX_LOGIN_FAILURES:
            return 0
        oldest = entries[0]
        return max(1, int(LOGIN_WINDOW_SECONDS - (current - oldest)) + 1)


def record_login_failure(key: str, now: float | None = None) -> None:
    current = time.time() if now is None else now
    with _login_lock:
        entries = _recent_failures(key, current)
        entries.append(current)
        _login_failures[key] = entries


def clear_login_failures(key: str) -> None:
    with _login_lock:
        _login_failures.pop(key, None)


def reset_login_throttle() -> None:
    """测试与排障用：清空全部失败计数。"""
    with _login_lock:
        _login_failures.clear()


def validate_password(password: str, username: str = "") -> str | None:
    """检查新口令强度，返回错误文案；None 表示通过。"""
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        return f"新密码至少需要 {MIN_PASSWORD_LENGTH} 位字符"
    if len(password) > 128:
        return "新密码不能超过 128 位字符"
    if password.lower() in _WEAK_PASSWORDS:
        return "该密码过于常见，请更换更复杂的密码"
    if username and password.lower() == username.lower():
        return "新密码不能与账号名相同"
    if password.isdigit() or password.isalpha():
        return "新密码需要同时包含字母与数字"
    return None


def auth_required() -> bool:
    return os.environ.get("SMART_HOME_AUTH", "on").strip().lower() not in (
        "off", "0", "false", "no")


def _secret() -> str:
    return os.environ.get("SMART_HOME_SECRET") or _RUNTIME_SECRET


def hash_password(password: str, iterations: int = _HASH_ITERATIONS) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def verify_password_hash(encoded: str | None, password: str) -> bool:
    if not encoded or not isinstance(password, str) or not password:
        return False
    try:
        algorithm, iterations, salt_hex, digest_hex = encoded.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                                     bytes.fromhex(salt_hex), int(iterations))
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def create_token(sub: str = DEFAULT_USERNAME, ttl: int = TOKEN_TTL,
                 now: int | None = None, ver: int = 1) -> tuple[str, int]:
    """签发令牌；ver 对应 users.token_version，改密后旧令牌因版本不匹配而失效。"""
    issued = int(now if now is not None else time.time())
    payload = {"sub": sub, "iat": issued, "exp": issued + ttl, "ver": int(ver)}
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
