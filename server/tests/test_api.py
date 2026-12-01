# -*- coding: utf-8 -*-


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["devices"] == 40 and body["rooms"] == 9


def test_rooms_and_devices(client):
    rooms = client.get("/api/rooms").json()
    assert len(rooms) == 9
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
                                                  "name": "测试沙发", "x": 10, "y": 20}).json()
    fid = created["id"]
    moved = client.patch(f"/api/furniture/{fid}", json={"x": 50}).json()
    assert moved["x"] == 50
    assert client.delete(f"/api/furniture/{fid}").status_code == 200
    assert client.delete(f"/api/furniture/{fid}").status_code == 404


def test_room_walls_and_crud(client):
    rooms = client.get("/api/rooms").json()
    living = next(r for r in rooms if r["id"] == "R2")
    assert len(living["walls"]) == len(living["polygon"]) == 4

    body = {"name": "测试书房", "polygon": [[900, 600], [1100, 600], [1100, 780], [900, 780]]}
    created = client.post("/api/rooms", json=body)
    assert created.status_code == 201
    room = created.json()
    assert room["walls"][0] == [900, 600, 1100, 600]

    bowtie = {"name": "测试自交", "polygon": [[900, 600], [1000, 700], [1000, 600], [900, 660]]}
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


def test_device_crud_and_unbind(client):
    room = client.post("/api/rooms", json={
        "name": "测试设备房",
        "polygon": [[1000, 40], [1180, 40], [1180, 200], [1000, 200]],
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
    assert all(rows[i]["id"] < rows[i + 1]["id"] for i in range(len(rows) - 1))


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
