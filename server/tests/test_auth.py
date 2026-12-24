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
    assert client.get("/api/rooms").status_code == 200

    token = client.post("/api/auth/login", json={
        "username": "root", "password": auth.DEFAULT_PASSWORD}).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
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
        with client.websocket_connect("/ws/state?token=bad") as ws:
            ws.receive_text()

    token, _ = auth.create_token()
    with client.websocket_connect(f"/ws/state?token={token}") as ws:
        assert ws.receive_json()["type"] == "hello"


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
