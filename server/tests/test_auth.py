# -*- coding: utf-8 -*-
import pytest
from starlette.websockets import WebSocketDisconnect

from app import auth


@pytest.fixture()
def auth_on(monkeypatch):
    monkeypatch.setenv("SMART_HOME_AUTH", "on")
    monkeypatch.setenv("SMART_HOME_SECRET", "test-secret")


def _room_body():
    return {"name": "鉴权测试房", "polygon": [[20, 670], [320, 670], [320, 790], [20, 790]]}


def test_status_and_login(client, auth_on):
    status = client.get("/api/auth/status").json()
    assert status == {"required": True, "configured": True}

    assert client.post("/api/auth/login", json={
        "username": "root", "password": "wrong"}).status_code == 401
    assert client.post("/api/auth/login", json={
        "username": "nobody", "password": auth.DEFAULT_PASSWORD}).status_code == 401
    login = client.post("/api/auth/login", json={
        "username": "root", "password": auth.DEFAULT_PASSWORD})
    assert login.status_code == 200
    body = login.json()
    assert body["required"] is True and body["token"] and body["expiresAt"]


def test_write_requires_token(client, auth_on):
    assert client.post("/api/rooms", json=_room_body()).status_code == 401
    # 只读接口同样要求登录，避免未授权读取户型、设备与配置
    assert client.get("/api/rooms").status_code == 401
    assert client.get("/api/devices").status_code == 401
    assert client.get("/api/config").status_code == 401
    # 健康检查与鉴权状态保持公开
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/auth/status").status_code == 200

    token = client.post("/api/auth/login", json={
        "username": "root", "password": auth.DEFAULT_PASSWORD}).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/rooms", headers=headers).status_code == 200
    created = client.post("/api/rooms", json=_room_body(), headers=headers)
    assert created.status_code == 201
    room_id = created.json()["id"]
    assert client.delete(f"/api/rooms/{room_id}", headers=headers).status_code == 200


def test_expired_token_is_rejected(client, auth_on):
    token, _ = auth.create_token(ttl=-10)
    response = client.post("/api/rooms", json=_room_body(),
                           headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


def test_websocket_requires_valid_token(client, auth_on):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws/state") as ws:
            ws.send_json({"type": "auth", "token": "bad"})
            ws.receive_text()

    # 旧式 URL 查询串令牌不再作为鉴权凭据
    token, _ = auth.create_token()
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/ws/state?token={token}") as ws:
            ws.send_json({"type": "hello"})
            ws.receive_text()

    with client.websocket_connect("/ws/state") as ws:
        ws.send_json({"type": "auth", "token": token})
        assert ws.receive_json()["type"] == "hello"


def test_login_rate_limited_after_failures(client, auth_on):
    auth.reset_login_throttle()
    bad = {"username": "root", "password": "definitely-wrong"}
    for _ in range(auth.MAX_LOGIN_FAILURES):
        assert client.post("/api/auth/login", json=bad).status_code == 401
    blocked = client.post("/api/auth/login", json={
        "username": "root", "password": auth.DEFAULT_PASSWORD})
    assert blocked.status_code == 429
    assert blocked.json()["detail"]["error"] == "AUTH_LOCKED"
    # 不同账号 / 来源不受同一计数影响
    other = client.post("/api/auth/login", json={
        "username": "user", "password": auth.DEFAULT_PASSWORD})
    assert other.status_code == 200
    auth.reset_login_throttle()
    ok = client.post("/api/auth/login", json={
        "username": "root", "password": auth.DEFAULT_PASSWORD})
    assert ok.status_code == 200
    auth.reset_login_throttle()


def test_change_password_revokes_old_tokens(client, auth_on):
    _, headers = _login(client, auth.DEFAULT_USERNAME)
    weak = client.post("/api/auth/change-password",
                       json={"oldPassword": auth.DEFAULT_PASSWORD, "newPassword": "123456"},
                       headers=headers)
    assert weak.status_code == 400 and weak.json()["detail"]["error"] == "WEAK_PASSWORD"
    assert client.post("/api/auth/change-password", json={
        "oldPassword": "wrong", "newPassword": "NewPass123"}).status_code == 401

    new_password = "SmartHome2026"
    changed = client.post("/api/auth/change-password", headers=headers,
                          json={"oldPassword": auth.DEFAULT_PASSWORD, "newPassword": new_password})
    assert changed.status_code == 200 and changed.json()["relogin"] is True
    # 改密后旧令牌立即失效
    assert client.get("/api/rooms", headers=headers).status_code == 401
    assert client.post("/api/auth/login", json={
        "username": auth.DEFAULT_USERNAME, "password": auth.DEFAULT_PASSWORD}).status_code == 401
    fresh = client.post("/api/auth/login", json={
        "username": auth.DEFAULT_USERNAME, "password": new_password})
    assert fresh.status_code == 200
    assert "usingDefaultPassword" in client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {fresh.json()['token']}"}).json()
    # 通过仓储层把测试账号口令恢复为默认值，避免影响同会话的其他用例
    from app import auth as auth_mod
    from app import main as app_main
    app_main.repo.update_password(auth.DEFAULT_USERNAME,
                                  auth_mod.hash_password(auth.DEFAULT_PASSWORD))
    auth.reset_login_throttle()


def _login(client, username):
    res = client.post("/api/auth/login", json={
        "username": username, "password": auth.DEFAULT_PASSWORD})
    assert res.status_code == 200, res.text
    body = res.json()
    return body, {"Authorization": f"Bearer {body['token']}"}


def test_roles_and_admin_permissions(client, auth_on):
    admin, admin_headers = _login(client, auth.DEFAULT_USERNAME)
    assert admin["role"] == "admin"
    member, member_headers = _login(client, auth.DEFAULT_MEMBER_USERNAME)
    assert member["role"] == "user"

    me = client.get("/api/auth/me", headers=member_headers).json()
    assert me["username"] == auth.DEFAULT_MEMBER_USERNAME and me["role"] == "user"

    assert client.put("/api/config", json={"climate": {"hysteresis": 1.2}},
                      headers=member_headers).status_code == 403
    assert client.get("/api/audit/logs", headers=member_headers).status_code == 403
    assert client.get("/api/config/audit", headers=member_headers).status_code == 403
    assert client.post("/api/rooms", json=_room_body(), headers=member_headers).status_code == 403
    assert client.get("/api/export", headers=member_headers).status_code == 403

    cmd = client.post("/api/devices/light.living/commands",
                      json={"capability": "power", "value": True}, headers=member_headers)
    assert cmd.status_code == 200 and cmd.json()["ok"]
    scene = client.post("/api/scenes/home/trigger", headers=member_headers)
    assert scene.status_code == 200

    scene_body = {
        "name": "成员场景",
        "actions": [{"deviceId": "light.living", "capability": "power", "value": False}],
    }
    assert client.put("/api/custom-scenes/member_demo", json=scene_body,
                      headers=member_headers).status_code == 200
    assert client.delete("/api/custom-scenes/member_demo",
                         headers=member_headers).status_code == 200

    logs = client.get("/api/audit/logs", params={"action": "scene.trigger", "limit": 50},
                      headers=admin_headers)
    assert logs.status_code == 200
    row = next(i for i in logs.json()["items"] if i["actor"] == auth.DEFAULT_MEMBER_USERNAME)
    assert row["targetId"] == "home" and row["detail"]["devices"]

    cmd_logs = client.get("/api/audit/logs", params={"action": "device.command", "limit": 50},
                          headers=admin_headers).json()
    assert any(i["actor"] == auth.DEFAULT_MEMBER_USERNAME
               and i["targetId"] == "light.living" for i in cmd_logs["items"])
