# -*- coding: utf-8 -*-
"""F2 类型元数据、可靠性与运维接口测试。"""
import sqlite3
from pathlib import Path

from app import auth

ROOT = Path(__file__).resolve().parents[2]


def test_furniture_type_icon_roundtrip(client):
    types = client.get("/api/furniture-types").json()
    assert all(t["icon"] for t in types)
    assert next(t for t in types if t["id"] == "sofa")["icon"] == "sofa"

    created = client.post("/api/furniture-types", json={
        "name": "书柜", "w": 100, "h": 35, "icon": "desk"})
    assert created.status_code == 201
    body = created.json()
    assert body["icon"] == "desk"
    type_id = body["id"]

    patched = client.patch(f"/api/furniture-types/{type_id}", json={"icon": "wardrobe"})
    assert patched.status_code == 200 and patched.json()["icon"] == "wardrobe"

    bad = client.patch(f"/api/furniture-types/{type_id}", json={"icon": "Bad Icon!"})
    assert bad.status_code == 400 and bad.json()["detail"]["error"] == "INVALID_ICON"

    default = client.post("/api/furniture-types", json={"name": "临时类型", "w": 60, "h": 60})
    assert default.status_code == 201 and default.json()["icon"] == "generic"
    client.delete(f"/api/furniture-types/{default.json()['id']}")
    client.delete(f"/api/furniture-types/{type_id}")


def test_device_types_expose_icon_and_model(client):
    types = client.get("/api/device-types").json()
    by_type = {t["type"]: t for t in types}
    assert by_type["ac"]["icon"] == "ac" and by_type["ac"]["model"] == "ac"
    assert by_type["thsensor"]["icon"] == "thsensor" and by_type["thsensor"]["model"] is None
    assert all("icon" in t and "model" in t for t in types)

    devices = client.get("/api/devices").json()
    light = next(d for d in devices if d["type"] == "light")
    assert light["icon"] == "light" and light["model"] == "light-ceiling"


def test_snapshot_keeps_furniture_type_icon(client):
    snapshot = client.get("/api/export").json()
    sofa = next(t for t in snapshot["furnitureTypes"] if t["id"] == "sofa")
    assert sofa["icon"] == "sofa"

    payload = {"furnitureTypes": [{"id": "sofa", "name": "沙发", "w": 220, "h": 90,
                                   "icon": "sofa"}]}
    res = client.post("/api/import", json=payload)
    assert res.status_code == 200

    invalid = {"furnitureTypes": [{"id": "sofa", "name": "沙发", "w": 220, "h": 90,
                                   "icon": "非法 图标"}]}
    bad = client.post("/api/import", json=invalid)
    assert bad.status_code == 400
    assert bad.json()["detail"]["details"][0]["field"] == "icon"


def test_sqlite_backup_is_consistent(client, tmp_path):
    from app import main as app_main
    dest = tmp_path / "backup" / "snapshot.db"
    out = app_main.repo.backup_to(str(dest))
    assert out == dest and dest.exists()
    conn = sqlite3.connect(str(dest))
    try:
        rooms = conn.execute("SELECT COUNT(*) FROM rooms").fetchone()[0]
        devices = conn.execute("SELECT COUNT(*) FROM devices").fetchone()[0]
    finally:
        conn.close()
    assert rooms >= 9 and devices >= 40


def test_maintenance_logs_are_exposed(client):
    from app import main as app_main
    app_main.repo.add_maintenance_log("test.probe", {"ok": True})
    rows = client.get("/api/maintenance/logs", params={"limit": 5}).json()
    assert rows and rows[0]["action"] == "test.probe"


def test_change_password_requires_auth_enabled(client):
    res = client.post("/api/auth/change-password", json={
        "oldPassword": auth.DEFAULT_PASSWORD, "newPassword": "StrongPass2026"})
    assert res.status_code == 400 and res.json()["detail"]["error"] == "AUTH_NOT_REQUIRED"


def test_new_device_type_only_needs_catalog_registration(client, monkeypatch):
    """扩展性：新增设备类型只需在目录登记能力，不修改控制层与前端代码。"""
    from app import catalog

    monkeypatch.setitem(catalog.TYPE_CAPS, "airmonitor", ["power"])
    monkeypatch.setitem(catalog.TYPE_NAMES, "airmonitor", "空气监测仪")
    monkeypatch.setitem(catalog.INITIAL_STATE, "airmonitor", {"power": False})

    types = client.get("/api/device-types").json()
    meta = next(t for t in types if t["type"] == "airmonitor")
    assert meta["name"] == "空气监测仪" and meta["icon"] == "generic" and meta["model"] is None

    created = client.post("/api/devices", json={"roomId": "R2", "type": "airmonitor"})
    assert created.status_code == 201
    device = created.json()
    assert device["icon"] == "generic" and device["model"] is None

    res = client.post(f"/api/devices/{device['id']}/commands",
                      json={"capability": "power", "value": True})
    assert res.status_code == 200 and res.json()["ok"] is True
    assert res.json()["state"]["power"] is True

    invalid = client.post(f"/api/devices/{device['id']}/commands",
                          json={"capability": "brightness", "value": 50})
    assert invalid.status_code == 400
    assert client.delete(f"/api/devices/{device['id']}").status_code == 200


def test_free_placement_skips_room_bounds(client):
    """3D 沙盘自由拖拽：free=true 允许落在房间外并落库；不传 free 仍保持原有几何约束。"""
    created = client.post("/api/furniture", json={"roomId": "R2", "typeId": "sofa", "name": "自由摆放测试"})
    assert created.status_code == 201
    fid = created.json()["id"]
    rejected = client.patch(f"/api/furniture/{fid}", json={"x": 1100, "y": 700})
    assert rejected.status_code == 400
    assert rejected.json()["detail"]["error"] == "FURNITURE_OUT_OF_ROOM"

    moved = client.patch(f"/api/furniture/{fid}", json={"x": 1100, "y": 700, "free": True})
    assert moved.status_code == 200
    assert (moved.json()["x"], moved.json()["y"]) == (1100, 700)
    rotated = client.patch(f"/api/furniture/{fid}", json={"rotation": 45, "free": True})
    assert rotated.status_code == 200 and rotated.json()["rotation"] == 45
    bad = client.patch(f"/api/furniture/{fid}", json={"rotation": 45.5, "free": True})
    assert bad.status_code == 422  # 旋转角在请求模型层即要求整数
    assert client.delete(f"/api/furniture/{fid}").status_code == 200

    device = client.post("/api/devices", json={"roomId": "R2", "type": "socket"}).json()
    out = client.patch(f"/api/devices/{device['id']}", json={"x": 5, "y": 5})
    assert out.status_code == 400 and out.json()["detail"]["error"] == "DEVICE_OUT_OF_ROOM"
    ok = client.patch(f"/api/devices/{device['id']}", json={"x": 5, "y": 5, "free": True})
    assert ok.status_code == 200 and (ok.json()["x"], ok.json()["y"]) == (5, 5)
    assert client.delete(f"/api/devices/{device['id']}").status_code == 200


def test_light_driver_auto_power_and_brightness(client):
    """模拟驱动：调色温/亮度时自动开灯，开灯时亮度为 0 自动补 80，保证灯可见。"""
    device = client.post("/api/devices", json={"roomId": "R2", "type": "light"}).json()
    did = device["id"]

    def command(capability, value):
        res = client.post(f"/api/devices/{did}/commands",
                          json={"capability": capability, "value": value})
        assert res.status_code == 200, res.text
        return res.json()["state"]

    state = command("colorTemp", 5000)
    assert state["power"] is True and state["brightness"] == 80 and state["colorTemp"] == 5000
    state = command("power", False)
    assert state["power"] is False
    state = command("brightness", 35)
    assert state["power"] is True and state["brightness"] == 35
    assert client.delete(f"/api/devices/{did}").status_code == 200


def test_device_auto_place_clears_custom_position(client):
    """auto=true 清空手动落点坐标（供撤销设备拖动使用），房间不变。"""
    created = client.post("/api/devices", json={"roomId": "R2", "type": "socket"}).json()
    did = created["id"]
    moved = client.patch(f"/api/devices/{did}", json={"x": 320, "y": 240, "free": True})
    assert moved.status_code == 200 and (moved.json()["x"], moved.json()["y"]) == (320, 240)
    auto = client.patch(f"/api/devices/{did}", json={"auto": True})
    assert auto.status_code == 200
    body = auto.json()
    assert body["x"] is None and body["y"] is None
    assert body["roomId"] == "R2"
    # 清除手动坐标后仍可按房间边界正常重新放置
    again = client.patch(f"/api/devices/{did}", json={"x": 320, "y": 240, "free": True})
    assert again.status_code == 200 and (again.json()["x"], again.json()["y"]) == (320, 240)
    assert client.delete(f"/api/devices/{did}").status_code == 200


def test_legacy_curtain_devices_removed_on_startup(tmp_path):
    """旧库中遗留的窗帘设备（类型已下线）会在仓库初始化迁移时连同状态/历史一并清理。"""
    from app.repository import Repository
    db = tmp_path / "legacy_curtain.db"
    repo = Repository(str(db))
    with repo.transaction() as c:
        c.execute("INSERT INTO devices(id,room_id,name,type,capabilities,driver) VALUES (?,?,?,?,?,?)",
                  ("curtain.x", "R2", "旧窗帘", "curtain", '["position"]', "sim"))
        c.execute("INSERT INTO device_states VALUES (?,?,?,?)",
                  ("curtain.x", '{"position":0}', 1, "2026-01-01T00:00:00"))
    reopened = Repository(str(db))
    assert reopened.get_device("curtain.x") is None
    assert all(d.get("type") != "curtain" for d in reopened.list_devices())


def test_password_policy():
    assert auth.validate_password("short") is not None
    assert auth.validate_password("12345678") is not None
    assert auth.validate_password("password") is not None
    assert auth.validate_password("onlyletters") is not None
    assert auth.validate_password("oundroot") is not None
    assert auth.validate_password("root", username="root") is not None
    assert auth.validate_password("Smart2026") is None


def test_sql_schema_and_seed_match_runtime_model(tmp_path):
    """sql/schema.sql 与 sql/seed.sql 能独立建库，且与运行时种子数据口径一致。"""
    from app.repository import Repository

    conn = sqlite3.connect(":memory:")
    try:
        conn.executescript((ROOT / "sql" / "schema.sql").read_text(encoding="utf-8"))
        conn.executescript((ROOT / "sql" / "seed.sql").read_text(encoding="utf-8"))
        counts = {
            table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("floors", "rooms", "openings", "devices", "device_states",
                          "state_logs", "env_samples", "scenes", "furniture_types", "furniture")
        }
        sql_tables = {r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    finally:
        conn.close()

    assert counts == {
        "floors": 2, "rooms": 16, "openings": 32, "devices": 59, "device_states": 59,
        "state_logs": 59, "env_samples": 5, "scenes": 4, "furniture_types": 8,
        "furniture": 20,
    }
    runtime = Repository(str(tmp_path / "sql_consistency.db"))
    with runtime.transaction() as c:
        runtime_tables = {r["name"] for r in c.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        runtime_counts = {
            table: c.execute(f"SELECT COUNT(*) AS n FROM {table}").fetchone()["n"]
            for table in ("floors", "rooms", "openings", "devices", "device_states",
                          "scenes", "furniture_types", "furniture")
        }
    assert runtime_tables == sql_tables
    for table in ("floors", "rooms", "openings", "devices", "device_states",
                  "scenes", "furniture_types", "furniture"):
        assert runtime_counts[table] == counts[table]


def test_sql_schema_and_seed_match_runtime_model(tmp_path):
    """sql/schema.sql 与 sql/seed.sql 能独立建库，且与运行时种子数据口径一致。"""
    from app.repository import Repository

    conn = sqlite3.connect(":memory:")
    try:
        conn.executescript((ROOT / "sql" / "schema.sql").read_text(encoding="utf-8"))
        conn.executescript((ROOT / "sql" / "seed.sql").read_text(encoding="utf-8"))
        counts = {
            table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("floors", "rooms", "openings", "devices", "device_states",
                          "state_logs", "env_samples", "scenes", "furniture_types", "furniture")
        }
        sql_tables = {r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    finally:
        conn.close()

    assert counts == {
        "floors": 2, "rooms": 16, "openings": 32, "devices": 59, "device_states": 59,
        "state_logs": 59, "env_samples": 5, "scenes": 4, "furniture_types": 8,
        "furniture": 20,
    }
    runtime = Repository(str(tmp_path / "sql_consistency.db"))
    with runtime.transaction() as c:
        runtime_tables = {r["name"] for r in c.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        runtime_counts = {
            table: c.execute(f"SELECT COUNT(*) AS n FROM {table}").fetchone()["n"]
            for table in ("floors", "rooms", "openings", "devices", "device_states",
                          "scenes", "furniture_types", "furniture")
        }
    assert runtime_tables == sql_tables
    for table in ("floors", "rooms", "openings", "devices", "device_states",
                  "scenes", "furniture_types", "furniture"):
        assert runtime_counts[table] == counts[table]
