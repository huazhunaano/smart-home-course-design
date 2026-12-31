# -*- coding: utf-8 -*-


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["devices"] == 65 and body["rooms"] == 16


def test_rooms_and_devices(client):
    rooms = client.get("/api/rooms").json()
    assert len(rooms) == 16
    kitchen = client.get("/api/devices", params={"room_id": "R4"}).json()
    assert len(kitchen) == 8
    assert {d["type"] for d in kitchen} >= {"hood", "dishwasher", "ricecooker", "fridge"}


def test_command_roundtrip(client):
    r = client.post("/api/devices/light.living/commands",
                    json={"capability": "brightness", "value": 70, "requestId": "api-1"})
    assert r.status_code == 200 and r.json()["ok"]
    d = client.get("/api/devices/light.living").json()
    assert d["state"]["brightness"] == 70


def test_command_errors(client):
    assert client.post("/api/devices/nope/commands",
                       json={"capability": "power", "value": True}).status_code == 404
    assert client.post("/api/devices/light.living/commands",
                       json={"capability": "brightness", "value": 500}).status_code == 400


def test_scene_trigger(client):
    r = client.post("/api/scenes/home/trigger")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] > 10 and body["failed"] == 0
    assert body["results"][0]["capability"]


def test_state_logs(client):
    logs = client.get("/api/devices/light.living/state-logs", params={"limit": 5}).json()
    assert len(logs) >= 1 and "state" in logs[0]


def test_furniture_crud(client):
    created = client.post("/api/furniture", json={"roomId": "R2", "typeId": "sofa",
                                                  "name": "测试沙发", "x": 420, "y": 40}).json()
    fid = created["id"]
    moved = client.patch(f"/api/furniture/{fid}", json={"x": 450}).json()
    assert moved["x"] == 450
    assert client.delete(f"/api/furniture/{fid}").status_code == 200
    assert client.delete(f"/api/furniture/{fid}").status_code == 404


def test_room_walls_and_crud(client):
    rooms = client.get("/api/rooms").json()
    living = next(r for r in rooms if r["id"] == "R2")
    assert len(living["walls"]) == len(living["polygon"]) == 4

    body = {"name": "测试书房", "polygon": [[60, 660], [360, 660], [360, 790], [60, 790]]}
    created = client.post("/api/rooms", json=body)
    assert created.status_code == 201
    room = created.json()
    assert room["walls"][0] == [60, 660, 360, 660]

    bowtie = {"name": "测试自交", "polygon": [[20, 670], [120, 770], [120, 670], [20, 720]]}
    assert client.post("/api/rooms", json=bowtie).status_code == 400

    assert client.post("/api/rooms", json=body).status_code == 409
    renamed = client.patch(f"/api/rooms/{room['id']}", json={"name": "测试书房 2"})
    assert renamed.status_code == 200 and renamed.json()["name"] == "测试书房 2"
    assert client.delete(f"/api/rooms/{room['id']}").status_code == 200
    assert client.delete(f"/api/rooms/{room['id']}").status_code == 404


def test_room_delete_blocked_when_occupied(client):
    r = client.delete("/api/rooms/R2")
    assert r.status_code == 409
    assert r.json()["detail"]["error"] == "ROOM_NOT_EMPTY"


def test_room_carve_corner_and_rejections(client):
    parent = client.post("/api/rooms", json={
        "name": "扣出测试父房间",
        "polygon": [[20, 650], [380, 650], [380, 790], [20, 790]],
    }).json()

    # 完全悬空、不贴墙：拒绝
    floating = client.post(f"/api/rooms/{parent['id']}/carve", json={
        "name": "悬空衣帽间",
        "polygon": [[120, 690], [220, 690], [220, 760], [120, 760]],
    })
    assert floating.status_code == 409
    assert floating.json()["detail"]["error"] == "ROOM_CARVE_NOT_TOUCHING"

    # 贯穿父房间，扣出后会把父房间切成两块：拒绝
    strip = client.post(f"/api/rooms/{parent['id']}/carve", json={
        "name": "贯穿衣帽间",
        "polygon": [[190, 650], [210, 650], [210, 790], [190, 790]],
    })
    assert strip.status_code == 409
    assert strip.json()["detail"]["error"] == "ROOM_CARVE_SPLITS"

    # 贴角扣出：父房间变 L 形，新房间共享两面墙
    carved = client.post(f"/api/rooms/{parent['id']}/carve", json={
        "name": "扣出测试衣帽间",
        "polygon": [[20, 650], [140, 650], [140, 720], [20, 720]],
    })
    assert carved.status_code == 201
    body = carved.json()
    child = body["room"]
    parent_now = body["parent"]
    assert child["id"] != parent["id"]
    assert len(parent_now["polygon"]) > 4
    assert parent_now["name"] == "扣出测试父房间"
    assert child["walls"] and len(child["polygon"]) == 4

    # 清理：先删子房间，区域应并回父房间；再删父房间
    assert client.delete(f"/api/rooms/{child['id']}").status_code == 200
    restored = next(r for r in client.get("/api/rooms").json() if r["id"] == parent["id"])
    assert len(restored["polygon"]) == 4
    assert {tuple(p) for p in restored["polygon"]} == {tuple(p) for p in parent["polygon"]}
    assert client.delete(f"/api/rooms/{parent['id']}").status_code == 200


def test_restore_orphan_carve_on_startup(tmp_path):
    import json

    from app import catalog
    from app.repository import Repository

    db_path = str(tmp_path / "orphan.db")
    repo = Repository(db_path)
    carved = [[400, 0], [400, 420], [760, 420], [760, 68.3],
              [700, 70], [700, 10], [760, 0]]
    with repo.transaction() as conn:
        conn.execute("UPDATE rooms SET polygon=?, walls=? WHERE id='R2'",
                     (json.dumps(carved), json.dumps(catalog.walls_from_polygon(carved))))

    reopened = Repository(db_path)
    r2 = reopened.get_room("R2")
    assert len(r2["polygon"]) == 4
    assert {tuple(p) for p in r2["polygon"]} == {
        (400, 0), (760, 0), (760, 420), (400, 420)
    }


def test_device_crud_and_unbind(client):
    room = client.post("/api/rooms", json={
        "name": "测试设备房",
        "polygon": [[610, 430], [750, 430], [750, 600], [610, 600]],
    }).json()
    types = client.get("/api/device-types").json()
    assert any(t["type"] == "light" and t["capabilities"] for t in types)

    created = client.post("/api/devices", json={
        "roomId": room["id"], "type": "light", "name": "测试灯",
    })
    assert created.status_code == 201
    device = created.json()
    assert device["capabilities"] == ["power", "brightness", "colorTemp"]
    assert device["state"]["power"] is False

    cmd = client.post(f"/api/devices/{device['id']}/commands",
                      json={"capability": "power", "value": True})
    assert cmd.status_code == 200 and cmd.json()["ok"]

    furniture = client.post("/api/furniture", json={
        "roomId": room["id"], "typeId": "desk", "name": "测试桌", "deviceId": device["id"],
    }).json()
    moved = client.patch(f"/api/devices/{device['id']}",
                         json={"name": "测试灯 2", "roomId": "R3"})
    assert moved.status_code == 200
    assert moved.json()["name"] == "测试灯 2" and moved.json()["roomId"] == "R3"
    assert [f["id"] for f in moved.json()["unboundFurniture"]] == [furniture["id"]]
    assert next(f for f in client.get("/api/furniture").json()
                if f["id"] == furniture["id"])["deviceId"] is None

    assert client.delete(f"/api/devices/{device['id']}").status_code == 200
    assert client.get(f"/api/devices/{device['id']}").status_code == 404
    assert client.post(f"/api/devices/{device['id']}/commands",
                       json={"capability": "power", "value": True}).status_code == 404
    bound = next(f for f in client.get("/api/furniture").json() if f["id"] == furniture["id"])
    assert bound["deviceId"] is None

    assert client.delete(f"/api/furniture/{furniture['id']}").status_code == 200
    assert client.delete(f"/api/rooms/{room['id']}").status_code == 200


def test_device_create_validation(client):
    assert client.post("/api/devices", json={"roomId": "R2", "type": "unknown"}).status_code == 400
    assert client.post("/api/devices", json={"roomId": "R99", "type": "light"}).status_code == 404


def test_furniture_type_crud(client):
    created = client.post("/api/furniture-types",
                          json={"name": "测试柜", "w": 80, "h": 40})
    assert created.status_code == 201
    item = created.json()
    patched = client.patch(f"/api/furniture-types/{item['id']}",
                           json={"name": "测试柜 2", "h": 45})
    assert patched.status_code == 200
    assert patched.json()["name"] == "测试柜 2" and patched.json()["h"] == 45

    furniture = client.post("/api/furniture", json={
        "roomId": "R2", "typeId": item["id"], "name": "测试家具",
    }).json()
    in_use = client.delete(f"/api/furniture-types/{item['id']}")
    assert in_use.status_code == 409
    assert in_use.json()["detail"]["error"] == "FURNITURE_TYPE_IN_USE"

    client.delete(f"/api/furniture/{furniture['id']}")
    assert client.delete(f"/api/furniture-types/{item['id']}").status_code == 200
    assert client.patch(f"/api/furniture-types/{item['id']}",
                        json={"name": "不存在"}).status_code == 404


def test_env_history(client):
    client.post("/api/env", json={"roomId": "R3", "temperature": 25.5, "humidity": 60})
    rows = client.get("/api/env/history", params={"room_id": "R3", "limit": 5}).json()
    assert rows[-1]["temperature"] == 25.5
    assert rows[-1]["humidity"] == 60
    assert all(rows[i]["ts"] <= rows[i + 1]["ts"] for i in range(len(rows) - 1))


def test_furniture_binding_rules(client):
    first = client.post("/api/furniture", json={
        "roomId": "R2", "typeId": "sofa", "name": "绑定测试沙发", "deviceId": "light.living",
    })
    assert first.status_code == 201
    furniture = first.json()

    duplicate = client.post("/api/furniture", json={
        "roomId": "R2", "typeId": "desk", "name": "重复绑定", "deviceId": "light.living",
    })
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"]["error"] == "DEVICE_ALREADY_BOUND"

    mismatch = client.patch(f"/api/furniture/{furniture['id']}",
                            json={"deviceId": "light.dining"})
    assert mismatch.status_code == 409
    assert mismatch.json()["detail"]["error"] == "DEVICE_ROOM_MISMATCH"

    unbound = client.patch(f"/api/furniture/{furniture['id']}", json={"deviceId": None})
    assert unbound.status_code == 200 and unbound.json()["deviceId"] is None
    assert client.delete(f"/api/furniture/{furniture['id']}").status_code == 200


def test_offline_and_reconnect(client):
    timeout = client.post("/api/devices/light.living/commands",
                          json={"capability": "power", "value": True,
                                "requestId": "timeout-api"})
    assert timeout.status_code == 504
    offline = client.get("/api/devices/light.living").json()
    assert offline["state"]["online"] is False

    recovered = client.post("/api/devices/light.living/reconnect")
    assert recovered.status_code == 200
    assert recovered.json()["state"]["online"] is True
    online = client.get("/api/devices/light.living").json()
    assert online["state"]["online"] is True


def test_command_result_has_updated_at(client):
    r = client.post("/api/devices/light.living/commands",
                    json={"capability": "brightness", "value": 55, "requestId": "ut-1"})
    assert r.status_code == 200
    body = r.json()
    assert body["updatedAt"]
    assert client.get("/api/devices/light.living").json()["updatedAt"] == body["updatedAt"]


def test_furniture_geometry_validation(client):
    out = client.post("/api/furniture", json={
        "roomId": "R2", "typeId": "sofa", "name": "越界沙发", "x": 700, "y": 10,
    })
    assert out.status_code == 400
    assert out.json()["detail"]["error"] == "FURNITURE_OUT_OF_ROOM"

    centered = client.post("/api/furniture", json={
        "roomId": "R2", "typeId": "sofa", "name": "居中沙发",
    })
    assert centered.status_code == 201
    item = centered.json()
    assert 400 <= item["x"] and item["x"] + 220 <= 760
    assert client.delete(f"/api/furniture/{item['id']}").status_code == 200


def test_seed_furniture_inside_rooms(client):
    from app.inventory import _furniture_fits
    rooms = {r["id"]: r["polygon"] for r in client.get("/api/rooms").json()}
    types = {t["id"]: t for t in client.get("/api/furniture-types").json()}
    for item in client.get("/api/furniture").json():
        t = types[item["typeId"]]
        assert _furniture_fits(item["x"], item["y"], t["w"], t["h"],
                              item["rotation"], rooms[item["roomId"]]), item["id"]


def test_room_overlap_rejected(client):
    r = client.post("/api/rooms", json={
        "name": "重叠房间", "polygon": [[450, 50], [550, 50], [550, 150], [450, 150]],
    })
    assert r.status_code == 409
    assert r.json()["detail"]["error"] == "ROOM_OVERLAP"


def test_room_resize_blocks_furniture(client):
    r = client.patch("/api/rooms/R2", json={
        "polygon": [[400, 0], [760, 0], [760, 100], [400, 100]],
    })
    assert r.status_code == 409
    assert r.json()["detail"]["error"] == "ROOM_FURNITURE_OUT_OF_BOUNDS"


def test_env_room_validation_and_cleanup(client):
    bad = client.post("/api/env", json={"roomId": "R99", "temperature": 25, "humidity": 50})
    assert bad.status_code == 404
    assert bad.json()["detail"]["error"] == "ROOM_NOT_FOUND"

    room = client.post("/api/rooms", json={
        "name": "临时采样房", "polygon": [[20, 670], [320, 670], [320, 790], [20, 790]],
    }).json()
    assert client.post("/api/env", json={
        "roomId": room["id"], "temperature": 22.5, "humidity": 48,
    }).status_code == 200
    assert client.delete(f"/api/rooms/{room['id']}").status_code == 200
    assert client.get("/api/env/history", params={"room_id": room["id"]}).json() == []
    assert client.get("/api/env/latest", params={"room_id": room["id"]}).status_code == 404


def test_scene_disabled(client):
    from app.main import repo
    repo._conn.execute("UPDATE scenes SET enabled=0 WHERE id='away'")
    repo._conn.commit()
    try:
        r = client.post("/api/scenes/away/trigger")
        assert r.status_code == 409
        assert r.json()["detail"]["error"] == "SCENE_DISABLED"
    finally:
        repo._conn.execute("UPDATE scenes SET enabled=1 WHERE id='away'")
        repo._conn.commit()


def test_scene_trigger_room_context(client):
    client.post("/api/env", json={"roomId": "R5", "temperature": 30, "humidity": 65})
    r = client.post("/api/scenes/night/trigger", params={"room_id": "R5"})
    assert r.status_code == 200
    ctx = r.json()["context"]
    assert ctx["roomId"] == "R5" and ctx["indoor"] == 30
    assert ctx["outdoorEstimated"] is True and ctx["outdoor"] == 30

    missing = client.post("/api/scenes/night/trigger", params={"room_id": "R99"})
    assert missing.status_code == 404
    assert missing.json()["detail"]["error"] == "ROOM_NOT_FOUND"


def test_config_update_changes_target_without_restart(client):
    cfg = client.get("/api/config").json()["config"]
    assert cfg["climate"]["summerEcoTarget"] == 27
    client.post("/api/env", json={"roomId": "R2", "temperature": 28, "humidity": 60})

    changed = client.put("/api/config", json={"climate": {"summerEcoTarget": 26}})
    assert changed.status_code == 200 and "climate" in changed.json()["changed"]
    run = client.post("/api/scenes/home/trigger",
                      params={"season": "summer", "presence": "nobody"}).json()
    assert run["decision"]["targetTemp"] == 26
    assert run["decision"]["reason"]

    audit = client.get("/api/config/audit").json()
    assert any(item["key"] == "climate" for item in audit)
    client.put("/api/config", json={"climate": {"summerEcoTarget": 27}})


def test_custom_scene_added_and_triggered(client):
    body = {"customScenes": {"study_off": {
        "name": "书房关灯",
        "actions": [{"deviceId": "light.entry", "capability": "power", "value": False}],
        "conditions": {"presence": "any"},
    }}}
    assert client.put("/api/config", json=body).status_code == 200
    scenes = client.get("/api/scenes").json()
    assert any(s["id"] == "study_off" and s.get("custom") for s in scenes)

    run = client.post("/api/scenes/study_off/trigger", params={"season": "mild"}).json()
    assert run["total"] == 1 and run["failed"] == 0
    assert run["decision"]["reason"]


def test_scene_condition_skips_away_when_someone_home(client):
    blocked = client.post("/api/scenes/away/trigger",
                          params={"presence": "anyone", "season": "summer"}).json()
    assert blocked["decision"]["allowed"] is False
    assert blocked["total"] == 0 and blocked["skipped"]
    assert "有人" in blocked["decision"]["reason"]

    allowed = client.post("/api/scenes/away/trigger",
                          params={"presence": "nobody", "season": "summer"}).json()
    assert allowed["decision"]["allowed"] is True
    assert allowed["total"] > 0 and allowed["skipped"] == []


def test_sleep_scene_allows_any_time(client):
    run = client.post("/api/scenes/sleep/trigger", params={
        "presence": "nobody", "season": "summer", "at": "2026-12-08T12:00:00",
    }).json()
    assert run["decision"]["allowed"] is True
    assert run["total"] > 0


def test_scene_time_gate_for_night(client):
    blocked = client.post("/api/scenes/night/trigger", params={
        "presence": "nobody", "season": "summer", "at": "2026-12-08T12:00:00",
    }).json()
    assert blocked["decision"]["allowed"] is False
    assert "时间" in blocked["decision"]["reason"]

    allowed = client.post("/api/scenes/night/trigger", params={
        "presence": "nobody", "season": "summer", "at": "2026-12-08T23:00:00",
    }).json()
    assert allowed["decision"]["allowed"] is True


def test_climate_tick_and_hysteresis(client):
    # 前面的接口测试可能手动操作过 ac.living，这里关闭手动接管窗口以便验证温控闭环
    client.put("/api/config", json={"automation": {"manualOverrideSeconds": 0}})
    client.post("/api/env", json={"roomId": "R2", "temperature": 30, "humidity": 60})
    first = client.post("/api/climate/tick", params={"season": "winter"}).json()
    living = next(d for d in first["decisions"] if d["deviceId"] == "ac.living")
    assert living["action"] == "cool" and living["targetTemp"] == 21
    device = client.get("/api/devices/ac.living").json()
    assert device["state"]["power"] is True and device["state"]["mode"] == "cool"

    second = client.post("/api/climate/tick", params={"season": "winter"}).json()
    again = next(d for d in second["decisions"] if d["deviceId"] == "ac.living")
    assert again["action"] == "hold"

    logs = client.get("/api/climate/decisions", params={"device_id": "ac.living"}).json()
    assert logs and logs[0]["reason"]


def test_device_and_furniture_search(client):
    lights = client.get("/api/devices", params={"type": "light"}).json()
    assert lights and all(d["type"] == "light" for d in lights)

    living = client.get("/api/devices", params={"q": "客厅"}).json()
    assert any("客厅" in d["name"] for d in living)
    assert client.get("/api/devices", params={"q": "不存在的设备"}).json() == []

    sofas = client.get("/api/furniture", params={"q": "沙发"}).json()
    assert sofas and all("沙发" in f["name"] for f in sofas)


def test_export_import_roundtrip(client):
    snapshot = client.get("/api/export").json()
    assert snapshot["version"] == 2
    assert len(snapshot["rooms"]) == 16 and len(snapshot["furniture"]) == 20

    changed = client.patch("/api/furniture/f1", json={"name": "临时改名"})
    assert changed.status_code == 200
    imported = client.post("/api/import", json=snapshot)
    assert imported.status_code == 200
    assert imported.json()["furniture"] == 20
    restored = next(f for f in client.get("/api/furniture").json() if f["id"] == "f1")
    assert restored["name"] == "客厅沙发"

    invalid = {"rooms": [{"id": "RX", "name": "坏房间",
                          "polygon": [[0, 0], [100, 0], [100, 100], [0, 100]]}]}
    bad = client.post("/api/import", json=invalid)
    assert bad.status_code == 400
    assert bad.json()["detail"]["error"] == "IMPORT_INVALID"
    assert bad.json()["detail"]["details"][0]["row"] == 1
    assert len(client.get("/api/rooms").json()) == 16


def test_csv_export_import(client):
    text = client.get("/api/export/furniture.csv").text
    assert text.lstrip("\ufeff").startswith("id,roomId,typeId,name,x,y,rotation,deviceId")
    imported = client.post("/api/import/csv", json={"kind": "furniture", "content": text})
    assert imported.status_code == 200 and imported.json()["furniture"] == 20

    devices = client.get("/api/export/devices.csv").text
    imported_devices = client.post("/api/import/csv", json={"kind": "devices", "content": devices})
    assert imported_devices.status_code == 200 and imported_devices.json()["devices"] == 65

    broken = client.post("/api/import/csv",
                         json={"kind": "furniture", "content": "id,roomId\nf1,R2\n"})
    assert broken.status_code == 400


def test_furniture_rename_and_move_room(client):
    created = client.post("/api/furniture", json={
        "roomId": "R2", "typeId": "desk", "name": "待改家具",
    }).json()
    moved = client.patch(f"/api/furniture/{created['id']}", json={
        "name": "已改名家具", "roomId": "R3", "x": 800, "y": 60,
    })
    assert moved.status_code == 200
    item = moved.json()
    assert item["name"] == "已改名家具" and item["roomId"] == "R3"
    assert any(f["id"] == item["id"] for f in
               client.get("/api/furniture", params={"room_id": "R3"}).json())
    assert client.delete(f"/api/furniture/{item['id']}").status_code == 200


def test_prune_logs_keeps_limit(client):
    from app.main import repo
    detail = repo.prune_logs(7, 5)
    count = repo._conn.execute("SELECT COUNT(*) AS n FROM state_logs").fetchone()["n"]
    assert count <= 5
    assert "expired" in detail and "excess" in detail
    assert repo.maintenance_logs(1)


def test_cors_allows_vite_alt_port(client):
    r = client.options("/api/rooms", headers={
        "Origin": "http://localhost:5174",
        "Access-Control-Request-Method": "GET",
    })
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == "http://localhost:5174"


def test_device_position_and_rotation(client):
    room = client.post("/api/rooms", json={
        "name": "测试定位房",
        "polygon": [[610, 430], [750, 430], [750, 600], [610, 600]],
    }).json()
    device = client.post("/api/devices", json={
        "roomId": room["id"], "type": "light", "name": "定位灯",
    }).json()
    did = device["id"]
    assert device["x"] is None and device["y"] is None and device["rotation"] == 0

    moved = client.patch(f"/api/devices/{did}", json={"x": 680, "y": 500, "rotation": 45})
    assert moved.status_code == 200
    body = moved.json()
    assert body["x"] == 680 and body["y"] == 500 and body["rotation"] == 45
    fetched = client.get(f"/api/devices/{did}").json()
    assert fetched["x"] == 680 and fetched["y"] == 500 and fetched["rotation"] == 45

    outside = client.patch(f"/api/devices/{did}", json={"x": 10, "y": 10})
    assert outside.status_code == 400
    assert outside.json()["detail"]["error"] == "DEVICE_OUT_OF_ROOM"

    wrapped = client.patch(f"/api/devices/{did}", json={"rotation": 370})
    assert wrapped.status_code == 200 and wrapped.json()["rotation"] == 10

    assert client.delete(f"/api/devices/{did}").status_code == 200
    assert client.delete(f"/api/rooms/{room['id']}").status_code == 200


def test_furniture_update_geometry_validation(client):
    created = client.post("/api/furniture", json={
        "roomId": "R2", "typeId": "desk", "name": "校验书桌", "x": 450, "y": 100,
    }).json()
    fid = created["id"]

    out = client.patch(f"/api/furniture/{fid}", json={"x": 700, "y": 10})
    assert out.status_code == 400
    assert out.json()["detail"]["error"] == "FURNITURE_OUT_OF_ROOM"

    bad_rotation = client.patch(f"/api/furniture/{fid}", json={"rotation": 45.5})
    assert bad_rotation.status_code == 422

    rotated = client.patch(f"/api/furniture/{fid}", json={"rotation": 90})
    assert rotated.status_code == 200 and rotated.json()["rotation"] == 90
    assert rotated.json()["x"] == 450 and rotated.json()["y"] == 100

    assert client.delete(f"/api/furniture/{fid}").status_code == 200


def test_export_import_preserves_device_position(client):
    room = client.post("/api/rooms", json={
        "name": "测试快照房",
        "polygon": [[610, 430], [750, 430], [750, 600], [610, 600]],
    }).json()
    device = client.post("/api/devices", json={
        "roomId": room["id"], "type": "light", "name": "快照灯",
    }).json()
    did = device["id"]
    assert client.patch(f"/api/devices/{did}",
                        json={"x": 680, "y": 500, "rotation": 30}).status_code == 200

    snapshot = client.get("/api/export").json()
    entry = next(d for d in snapshot["devices"] if d["id"] == did)
    assert entry["x"] == 680 and entry["y"] == 500 and entry["rotation"] == 30

    assert client.patch(f"/api/devices/{did}", json={"rotation": 0}).status_code == 200
    imported = client.post("/api/import", json=snapshot)
    assert imported.status_code == 200
    restored = client.get(f"/api/devices/{did}").json()
    assert restored["x"] == 680 and restored["y"] == 500 and restored["rotation"] == 30

    assert client.delete(f"/api/devices/{did}").status_code == 200
    assert client.delete(f"/api/rooms/{room['id']}").status_code == 200


def test_floors_and_room_floor(client):
    floors = client.get("/api/floors").json()
    assert any(f["id"] == "F1" and f["roomCount"] >= 9 for f in floors)
    assert any(f["id"] == "F2" and f["roomCount"] >= 7 for f in floors)

    created = client.post("/api/floors", json={"name": "三层", "elevation": 6.0})
    assert created.status_code == 201
    floor = created.json()
    assert floor["id"] == "F3" and floor["elevation"] == 6.0

    room = client.post("/api/rooms", json={
        "name": "三层书房", "floorId": "F3",
        "polygon": [[20, 670], [220, 670], [220, 790], [20, 790]],
    })
    assert room.status_code == 201 and room.json()["floorId"] == "F3"
    room_id = room.json()["id"]
    on_floor = client.get("/api/rooms", params={"floor_id": "F3"}).json()
    assert [r["id"] for r in on_floor] == [room_id]
    assert client.delete(f"/api/floors/{floor['id']}").status_code == 409
    assert client.delete(f"/api/rooms/{room_id}").status_code == 200
    assert client.delete(f"/api/floors/{floor['id']}").status_code == 200


def test_openings_crud_and_validation(client):
    items = client.get("/api/openings").json()
    assert len(items) >= 17 and {i["kind"] for i in items} == {"door", "window"}

    created = client.post("/api/openings", json={
        "roomId": "R2", "kind": "door", "x1": 500, "y1": 420, "x2": 570, "y2": 420,
    })
    assert created.status_code == 201
    oid = created.json()["id"]
    patched = client.patch(f"/api/openings/{oid}", json={"swing": -1})
    assert patched.status_code == 200 and patched.json()["swing"] == -1

    bad_kind = client.post("/api/openings", json={
        "roomId": "R2", "kind": "gate", "x1": 500, "y1": 420, "x2": 570, "y2": 420,
    })
    assert bad_kind.status_code == 400
    bad_size = client.post("/api/openings", json={
        "roomId": "R2", "kind": "window", "x1": 500, "y1": 420, "x2": 502, "y2": 420,
    })
    assert bad_size.status_code == 400
    assert client.delete(f"/api/openings/{oid}").status_code == 200


def test_realistic_template_and_restore(client):
    snapshot = client.get("/api/export").json()
    applied = client.post("/api/floorplans/realistic-template")
    assert applied.status_code == 200
    body = applied.json()
    assert body["rooms"] == 9 and body["furniture"] == 10 and body["openings"] >= 18
    r2 = next(r for r in client.get("/api/rooms").json() if r["id"] == "R2")
    assert r2["polygon"] == [[280, 0], [760, 0], [760, 420], [280, 420]]
    f1 = next(f for f in client.get("/api/furniture").json() if f["id"] == "f1")
    assert (f1["x"], f1["y"]) == (360, 60)
    # 应用一层模板不应删除二层房间与家具
    assert any(r["id"] == "R10" and r.get("floorId") == "F2"
               for r in client.get("/api/rooms").json())
    assert any(f["id"] == "f11" for f in client.get("/api/furniture").json())

    restored = client.post("/api/import", json=snapshot)
    assert restored.status_code == 200
    r2_back = next(r for r in client.get("/api/rooms").json() if r["id"] == "R2")
    assert r2_back["polygon"] == [[400, 0], [760, 0], [760, 420], [400, 420]]


def test_custom_scene_crud_and_audit(client):
    body = {
        "name": "观影模式",
        "actions": [
            {"deviceId": "light.living", "capability": "power", "value": True},
            {"deviceId": "ac.living", "capability": "targetTemp", "value": 24},
        ],
    }
    created = client.put("/api/custom-scenes/watch_demo", json=body)
    assert created.status_code == 200
    assert created.json()["name"] == "观影模式"
    scenes = client.get("/api/scenes").json()
    assert any(s["id"] == "watch_demo" and s.get("custom") for s in scenes)

    triggered = client.post("/api/scenes/watch_demo/trigger")
    assert triggered.status_code == 200
    assert triggered.json()["total"] == 2

    audit = client.get("/api/audit/logs", params={"action": "scene.trigger", "limit": 20}).json()
    row = next(i for i in audit["items"] if i["targetId"] == "watch_demo")
    assert row["targetName"] == "观影模式"
    assert row["detail"]["devices"] and all("power" in d for d in row["detail"]["devices"])

    deleted = client.delete("/api/custom-scenes/watch_demo")
    assert deleted.status_code == 200
    assert client.delete("/api/custom-scenes/watch_demo").status_code == 404
    actions = {i["action"] for i in
               client.get("/api/audit/logs", params={"q": "watch_demo"}).json()["items"]}
    assert {"scene.create", "scene.delete"} <= actions


def test_demo_member_seeded_for_existing_database(tmp_path):
    from app.repository import Repository
    db_path = str(tmp_path / "legacy.db")
    repo = Repository(db_path)
    repo._conn.execute("DELETE FROM users WHERE username = 'user'")
    repo._conn.commit()
    assert repo.get_user("user") is None

    reopened = Repository(db_path)
    member = reopened.get_user("user")
    assert member is not None and member["role"] == "user"
    assert reopened.get_user("root")["role"] == "admin"


def test_weather_outdoor_and_scene_context(client, monkeypatch):
    from app import weather

    offline = client.get("/api/weather/outdoor", params={"force": "true"}).json()
    assert offline["available"] is False and offline["source"] == "Open-Meteo"

    monkeypatch.delenv("SMART_HOME_WEATHER_OFFLINE", raising=False)
    monkeypatch.setattr(weather, "_request_open_meteo", lambda lat, lon: (12.3, 67.0))
    weather.clear_cache()
    live = client.get("/api/weather/outdoor", params={"force": "true"}).json()
    assert live["available"] is True and live["temperature"] == 12.3 and live["humidity"] == 67
    assert live["city"] == "上海" and live["source"] == "Open-Meteo"

    run = client.post("/api/scenes/home/trigger",
                      params={"season": "winter", "presence": "nobody"}).json()
    assert run["decision"]["outdoor"] == 12.3
    assert run["decision"]["outdoorEstimated"] is False


def test_scene_delay_and_away_scene_completion(client):
    client.post("/api/devices/lock.entry/commands",
                json={"capability": "lockState", "value": "unlocked"})
    client.post("/api/devices/waterheater.bath/commands",
                json={"capability": "power", "value": True})
    away = client.post("/api/scenes/away/trigger", params={"presence": "nobody"})
    assert away.status_code == 200
    assert client.get("/api/devices/lock.entry").json()["state"]["lockState"] == "locked"
    assert client.get("/api/devices/waterheater.bath").json()["state"]["power"] is False

    bad = {"name": "延时过长", "actions": [
        {"deviceId": "light.entry", "capability": "power", "value": True, "delay": 99}]}
    assert client.put("/api/custom-scenes/delay_bad", json=bad).status_code == 400

    body = {"name": "延时开灯", "actions": [
        {"deviceId": "light.entry", "capability": "power", "value": True, "delay": 0.2}]}
    assert client.put("/api/custom-scenes/delay_demo", json=body).status_code == 200
    import time as _time
    started = _time.perf_counter()
    run = client.post("/api/scenes/delay_demo/trigger")
    elapsed = _time.perf_counter() - started
    assert run.status_code == 200 and run.json()["total"] == 1
    assert elapsed >= 0.18
    assert client.get("/api/devices/light.entry").json()["state"]["power"] is True
    assert client.delete("/api/custom-scenes/delay_demo").status_code == 200


def test_nl_parse_execute_and_confirm(client):
    parsed = client.post("/api/nl/parse", json={"text": "把客厅空调调到 26 度"}).json()
    assert parsed["ok"] is True and parsed["needsConfirm"] is False
    caps = {(c["deviceId"], c["capability"], c["value"]) for c in parsed["commands"]}
    assert ("ac.living", "targetTemp", 26) in caps and ("ac.living", "power", True) in caps

    bad = client.post("/api/nl/execute", json={"text": "把客厅空调调到 99 度"}).json()
    assert bad["ok"] is False and bad["executed"] is False

    lamp = client.post("/api/nl/execute", json={"text": "打开客厅灯"}).json()
    assert lamp["ok"] is True and lamp["executed"] is True
    assert client.get("/api/devices/light.living").json()["state"]["power"] is True

    # 危险操作（解锁门锁）必须二次确认
    client.post("/api/devices/lock.entry/commands",
                json={"capability": "lockState", "value": "locked"})
    preview = client.post("/api/nl/execute", json={"text": "解锁玄关门锁"}).json()
    assert preview["ok"] is True and preview["needsConfirm"] is True and preview["executed"] is False
    assert client.get("/api/devices/lock.entry").json()["state"]["lockState"] == "locked"
    confirmed = client.post("/api/nl/execute", json={"text": "解锁玄关门锁", "confirmed": True}).json()
    assert confirmed["executed"] is True
    assert client.get("/api/devices/lock.entry").json()["state"]["lockState"] == "unlocked"

    logs = client.get("/api/audit/logs", params={"action": "nl.execute", "limit": 20}).json()
    assert logs["items"] and any("解锁玄关门锁" in (i["detail"].get("text") or "")
                                 for i in logs["items"])


def test_e1_automation_rules_and_manual_override(client):
    assert client.post("/api/demo/switch", json={"mode": "full"}).status_code == 200
    client.put("/api/config", json={"automation": {
        "enabled": True, "autoLight": True, "autoDehumidify": True,
        "autoOffUnoccupied": True, "lightLuxThreshold": 80, "lightHysteresis": 20,
        "dehumidifyHumidity": 70, "dehumidifyHysteresis": 5,
        "unoccupiedIdleSec": 300, "manualOverrideSeconds": 0,
    }})
    client.post("/api/devices/light.living/commands", json={"capability": "power", "value": False})
    client.post("/api/devices/ac.living/commands", json={"capability": "power", "value": False})
    client.post("/api/devices/presence.living/sensor", json={"presence": True, "idleSec": 0})
    client.post("/api/devices/lux.living/sensor", json={"lux": 20})
    client.post("/api/env", json={"roomId": "R2", "temperature": 26, "humidity": 75})

    tick = client.post("/api/automation/tick", params={"season": "mild"})
    assert tick.status_code == 200
    living_light = client.get("/api/devices/light.living").json()["state"]
    living_ac = client.get("/api/devices/ac.living").json()["state"]
    assert living_light["power"] is True and living_light["brightness"] == 70
    assert living_ac["power"] is True and living_ac["mode"] == "dry"
    rules = {d["rule"] for d in client.get("/api/automation/decisions").json()}
    assert {"light", "humidity"} <= rules

    # 低湿回差后停止除湿
    client.post("/api/env", json={"roomId": "R2", "temperature": 26, "humidity": 60})
    client.post("/api/automation/tick", params={"season": "mild"})
    assert client.get("/api/devices/ac.living").json()["state"]["power"] is False

    # 无人超时自动关闭灯光
    client.post("/api/devices/presence.living/sensor", json={"presence": False, "idleSec": 400})
    client.post("/api/automation/tick", params={"season": "mild"})
    assert client.get("/api/devices/light.living").json()["state"]["power"] is False
    auto_logs = client.get("/api/automation/decisions").json()
    assert any(d["rule"] == "unoccupied" and d["deviceId"] == "light.living" for d in auto_logs)

    # 手动接管：近期手动命令后自动策略让位，窗口关闭后恢复
    client.post("/api/devices/presence.living/sensor", json={"presence": True, "idleSec": 0})
    client.put("/api/config", json={"automation": {"manualOverrideSeconds": 1800}})
    client.post("/api/devices/ac.living/commands", json={"capability": "power", "value": False})
    client.post("/api/env", json={"roomId": "R2", "temperature": 30, "humidity": 50})
    client.post("/api/automation/tick", params={"season": "summer"})
    assert client.get("/api/devices/ac.living").json()["state"]["power"] is False
    client.put("/api/config", json={"automation": {"manualOverrideSeconds": 0}})
    client.post("/api/automation/tick", params={"season": "summer"})
    assert client.get("/api/devices/ac.living").json()["state"]["power"] is True
    assert client.put("/api/config", json={"automation": {"unknown": 1}}).status_code == 400


def test_demo_switch_blank_and_full(client):
    blank = client.post("/api/demo/switch", json={"mode": "blank"})
    assert blank.status_code == 200 and blank.json()["rooms"] == 0
    assert client.get("/api/rooms").json() == []
    assert client.get("/api/devices").json() == []
    empty_scene = client.post("/api/scenes/home/trigger").json()
    assert empty_scene["total"] == 0

    full = client.post("/api/demo/switch", json={"mode": "full"})
    assert full.status_code == 200
    body = full.json()
    assert body["rooms"] == 16 and body["devices"] == 65
    assert body["furniture"] == 20 and body["openings"] >= 32
    floors = {f["id"]: f for f in client.get("/api/floors").json()}
    assert floors["F1"]["roomCount"] == 9 and floors["F2"]["roomCount"] == 7
    logs = client.get("/api/audit/logs", params={"action": "demo.switch"}).json()
    assert len(logs["items"]) >= 2


def test_weather_location_configurable_by_admin(client, monkeypatch):
    from app import weather

    calls = []
    monkeypatch.delenv("SMART_HOME_WEATHER_OFFLINE", raising=False)
    monkeypatch.setattr(weather, "_request_open_meteo",
                        lambda lat, lon: (calls.append((lat, lon)) or (5.5, 42.0)))
    weather.clear_cache()
    res = client.put("/api/config", json={"weather": {
        "city": "北京", "latitude": 39.9042, "longitude": 116.4074,
    }})
    assert res.status_code == 200 and "weather" in res.json()["changed"]
    assert res.json()["config"]["weather"]["city"] == "北京"
    outdoor = client.get("/api/weather/outdoor", params={"force": "true"}).json()
    assert outdoor["available"] is True and outdoor["city"] == "北京"
    assert outdoor["temperature"] == 5.5 and outdoor["humidity"] == 42
    assert calls and abs(calls[-1][0] - 39.9042) < 1e-6 and abs(calls[-1][1] - 116.4074) < 1e-6

    assert client.put("/api/config", json={"weather": {"city": ""}}).status_code == 400
    assert client.put("/api/config", json={"weather": {"latitude": 100}}).status_code == 400
    assert client.put("/api/config", json={"weather": {"unknown": 1}}).status_code == 400
    # 恢复默认上海
    client.put("/api/config", json={"weather": {
        "city": "上海", "latitude": 31.2304, "longitude": 121.4737,
    }})


def test_weather_outdoor_uses_client_location(client, monkeypatch):
    from app import weather

    calls = []
    monkeypatch.delenv("SMART_HOME_WEATHER_OFFLINE", raising=False)
    monkeypatch.setattr(weather, "_request_open_meteo",
                        lambda lat, lon: (calls.append((lat, lon)) or (21.5, 63.0)))
    monkeypatch.setattr(weather, "_request_reverse_geocode", lambda lat, lon: "广州市")
    weather.clear_cache()

    res = client.get("/api/weather/outdoor", params={
        "force": "true", "lat": "23.1291", "lon": "113.2644",
    })
    assert res.status_code == 200
    data = res.json()
    assert data["available"] is True and data["located"] is True
    assert data["city"] == "广州市" and data["temperature"] == 21.5
    assert calls and abs(calls[-1][0] - 23.1291) < 1e-6 and abs(calls[-1][1] - 113.2644) < 1e-6

    # 反查城市失败时回退为“当前位置”
    weather.clear_cache()
    monkeypatch.setattr(weather, "_request_reverse_geocode",
                        lambda lat, lon: (_ for _ in ()).throw(RuntimeError("offline")))
    fallback = client.get("/api/weather/outdoor", params={
        "force": "true", "lat": "30.5", "lon": "114.3",
    }).json()
    assert fallback["available"] is True and fallback["city"] == "当前位置"

    assert client.get("/api/weather/outdoor", params={"lat": 100, "lon": 113}).status_code == 400
    assert client.get("/api/weather/outdoor", params={"lat": 30.5}).status_code == 400
