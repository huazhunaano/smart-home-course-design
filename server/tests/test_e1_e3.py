# -*- coding: utf-8 -*-
"""E1 环境自适应与 E3 自然语言控制的边界测试。"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from app import nlp
from app.climate import ClimateLoop
from app.config import DEFAULT_CONFIG
from app.control import ControlService
from app.drivers import DriverRegistry
from app.repository import Repository


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def repo(tmp_path):
    return Repository(str(tmp_path / "e1e3.db"))


@pytest.fixture()
def env(tmp_path):
    repo = Repository(str(tmp_path / "e1e3-loop.db"))
    drivers = DriverRegistry(repo)
    control = ControlService(repo, drivers, broadcast=lambda payload: None)
    loop = ClimateLoop(
        repo, control,
        weather_provider=lambda settings=None: {"available": True, "temperature": 33.0},
    )
    return repo, drivers, control, loop


def set_auto(repo, **overrides):
    repo.set_config("automation", {**DEFAULT_CONFIG["automation"], **overrides})


def send(control, device_id, capability, value, source="manual"):
    return run(control.send({"deviceId": device_id, "capability": capability,
                             "value": value, "source": source}))


def simulate(repo, drivers, device_id, values, online=True):
    device = repo.get_device(device_id)
    state = drivers.get(device_id).set_state_values({**values, "online": online})
    if not online:
        state = {**state, "online": False}
    repo.save_state(device_id, state, device["version"], "simulator:sensor")


# ---------- E1 环境自适应 ----------

def test_stale_env_sample_is_ignored_until_fresh_arrives(env):
    repo, drivers, control, loop = env
    set_auto(repo, manualOverrideSeconds=0, autoLight=False)
    send(control, "ac.living", "power", False)
    old_ts = (datetime.now(timezone.utc).astimezone()
              - timedelta(hours=1)).isoformat(timespec="seconds")
    with repo.transaction() as conn:
        conn.execute("UPDATE env_samples SET ts=? WHERE room_id='R2'", (old_ts,))

    decisions = run(loop.tick(season="summer"))
    assert repo.get_device("ac.living")["state"]["power"] is False
    assert not any(d["deviceId"] == "ac.living" for d in decisions)

    repo.add_env("R2", 30.0, 50.0)
    decisions = run(loop.tick(season="summer"))
    state = repo.get_device("ac.living")["state"]
    assert state["power"] is True and state["mode"] == "cool" and state["targetTemp"] == 26
    assert any(d["deviceId"] == "ac.living" and d["targetTemp"] == 26 for d in decisions)


def test_offline_sensors_disable_related_rules(env):
    repo, drivers, control, loop = env
    set_auto(repo, manualOverrideSeconds=0, autoLight=True, autoOffUnoccupied=True)

    # 人体传感器离线：不能判断无人，不应自动关灯
    send(control, "light.living", "power", True)
    simulate(repo, drivers, "presence.living", {"presence": False, "idleSec": 900}, online=False)
    run(loop.tick(season="mild"))
    assert repo.get_device("light.living")["state"]["power"] is True
    assert not any(d["deviceId"] == "light.living" and d["rule"] == "unoccupied"
                   for d in repo.automation_decisions(50))

    # 光照传感器离线：低照度时不应自动开灯
    send(control, "light.living", "power", False)
    simulate(repo, drivers, "presence.living", {"presence": True, "idleSec": 0})
    simulate(repo, drivers, "lux.living", {"lux": 5}, online=False)
    run(loop.tick(season="mild"))
    assert repo.get_device("light.living")["state"]["power"] is False
    simulate(repo, drivers, "lux.living", {"lux": 5})
    run(loop.tick(season="mild"))
    assert repo.get_device("light.living")["state"]["power"] is True

    # 温湿度传感器离线：有采样也不能驱动温控
    send(control, "ac.living", "power", False)
    repo.add_env("R2", 30.0, 50.0)
    simulate(repo, drivers, "thsensor.living", {"temperature": 30.0, "humidity": 50.0}, online=False)
    run(loop.tick(season="summer"))
    assert repo.get_device("ac.living")["state"]["power"] is False
    simulate(repo, drivers, "thsensor.living", {"temperature": 30.0, "humidity": 50.0})
    run(loop.tick(season="summer"))
    assert repo.get_device("ac.living")["state"]["power"] is True


def test_dehumidify_keeps_dry_mode_inside_hysteresis_band(env):
    repo, drivers, control, loop = env
    set_auto(repo, manualOverrideSeconds=0, autoLight=False)
    send(control, "ac.living", "power", False)
    repo.add_env("R2", 26.0, 75.0)
    run(loop.tick(season="mild"))
    state = repo.get_device("ac.living")["state"]
    assert state["power"] is True and state["mode"] == "dry"

    # 67% 落在 65–70% 滞回带：保持抽湿，不被温控规则改成制冷
    repo.add_env("R2", 28.0, 67.0)
    run(loop.tick(season="mild"))
    state = repo.get_device("ac.living")["state"]
    assert state["power"] is True and state["mode"] == "dry"

    # 降到 64% 以下才停止除湿
    repo.add_env("R2", 28.0, 64.0)
    run(loop.tick(season="mild"))
    assert repo.get_device("ac.living")["state"]["power"] is False


def test_manual_nl_and_scene_operations_defer_automation(env):
    repo, drivers, control, loop = env
    set_auto(repo, manualOverrideSeconds=1800, autoLight=False)
    repo.add_env("R2", 30.0, 50.0)
    for source in ("manual", "nl", "scene:home"):
        send(control, "ac.living", "power", False, source=source)
        run(loop.tick(season="summer"))
        assert repo.get_device("ac.living")["state"]["power"] is False

    set_auto(repo, manualOverrideSeconds=0, autoLight=False)
    run(loop.tick(season="summer"))
    assert repo.get_device("ac.living")["state"]["power"] is True


def test_extreme_outdoor_temperature_falls_back_to_indoor(env):
    repo, drivers, control, loop = env
    set_auto(repo, manualOverrideSeconds=0, autoLight=False)
    loop.weather_provider = lambda settings=None: {"available": True, "temperature": 999.0}
    send(control, "ac.living", "power", False)
    repo.add_env("R2", 29.0, 50.0)
    run(loop.tick(season="summer"))
    state = repo.get_device("ac.living")["state"]
    # 室外异常值被丢弃后按室内 29℃ 取夏季节能档 27℃，而不是按 ≥30℃ 取 26℃
    assert state["power"] is True and state["targetTemp"] == 27


def test_sample_sensors_heartbeat_and_change_only(env):
    repo, drivers, control, loop = env
    simulate(repo, drivers, "thsensor.living", {"temperature": 29.5, "humidity": 68.0})
    loop.sample_sensors()
    latest = repo.latest_env("R2")
    assert latest["temperature"] == 29.5 and latest["humidity"] == 68.0
    # 无变化且未到心跳间隔时不重复写入
    assert loop.sample_sensors() == 0
    # 读数变化立即写入
    simulate(repo, drivers, "thsensor.living", {"temperature": 30.0, "humidity": 70.0})
    assert loop.sample_sensors() >= 1
    latest = repo.latest_env("R2")
    assert latest["temperature"] == 30.0 and latest["humidity"] == 70.0
    # 读数不变但超过心跳间隔时补一次采样，保证自动策略读到新鲜数据
    later = datetime.now(timezone.utc).astimezone() + timedelta(seconds=600)
    assert loop.sample_sensors(now=later) >= 1
    assert repo.latest_env("R2")["temperature"] == 30.0


# ---------- E3 自然语言控制 ----------

def parse(repo, text):
    return nlp.parse_command(repo, text)


def caps_of(result, device_id):
    return {(c["capability"], c["value"]) for c in result["commands"]
            if c["deviceId"] == device_id}


def test_chinese_numerals_and_full_width_digits(repo):
    parsed = parse(repo, "把客厅空调调到二十六度")
    assert parsed["ok"] and ("targetTemp", 26) in caps_of(parsed, "ac.living")
    lamp = parse(repo, "把客厅灯亮度调到六十％")
    assert lamp["ok"] and ("brightness", 60) in caps_of(lamp, "light.living")
    wide = parse(repo, "把客厅空调调到２６度")
    assert wide["ok"] and ("targetTemp", 26) in caps_of(wide, "ac.living")
    assert nlp.cn_to_int("一百二十") == 120 and nlp.cn_to_int("十五") == 15


def test_light_off_phrases_and_relative_brightness(repo):
    off = parse(repo, "把客厅灯关了")
    assert off["ok"] and ("power", False) in caps_of(off, "light.living")
    all_off = parse(repo, "关灯")
    assert all_off["ok"] and ("power", False) in caps_of(all_off, "light.living")
    bright = parse(repo, "把客厅灯调亮一点")
    assert bright["ok"] and ("brightness", 40) in caps_of(bright, "light.living")
    assert ("power", True) in caps_of(bright, "light.living")


def test_ac_modes_and_auto_fan(repo):
    cool = parse(repo, "把客厅空调调到制冷")
    assert cool["ok"] and ("mode", "cool") in caps_of(cool, "ac.living")
    assert ("power", True) in caps_of(cool, "ac.living")
    fan = parse(repo, "把客厅空调风速调成自动")
    assert fan["ok"] and ("fanSpeed", "auto") in caps_of(fan, "ac.living")
    assert ("mode", "auto") not in caps_of(fan, "ac.living")
    auto_wind = parse(repo, "客厅空调开到自动风")
    assert auto_wind["ok"] and ("fanSpeed", "auto") in caps_of(auto_wind, "ac.living")


def test_relative_temperature_and_waterheater_clamp(repo):
    up = parse(repo, "把客厅空调调高两度")
    assert up["ok"] and ("targetTemp", 28) in caps_of(up, "ac.living")
    down = parse(repo, "把客厅空调调低三度")
    assert down["ok"] and ("targetTemp", 23) in caps_of(down, "ac.living")
    heater = parse(repo, "把电热水器调高二十度")
    assert heater["ok"] and ("targetTemp", 60) in caps_of(heater, "waterheater.bath")


def test_multi_clause_and_inherited_context(repo):
    combined = parse(repo, "打开客厅灯并把客厅空调调到26度")
    assert combined["ok"] and combined["parser"] == "keyword"
    assert ("power", True) in caps_of(combined, "light.living")
    assert ("targetTemp", 26) in caps_of(combined, "ac.living")

    inherited = parse(repo, "把客厅空调调到26度，风速调成自动")
    assert inherited["ok"]
    assert ("targetTemp", 26) in caps_of(inherited, "ac.living")
    assert ("fanSpeed", "auto") in caps_of(inherited, "ac.living")

    multi_room = parse(repo, "打开客厅和次卧的灯")
    assert multi_room["ok"]
    assert ("power", True) in caps_of(multi_room, "light.living")
    assert ("power", True) in caps_of(multi_room, "light.second")
    assert set(multi_room["intent"]["roomIds"]) == {"R2", "R6"}


def test_room_floor_disambiguation_and_errors(repo):
    ambiguous = parse(repo, "打开主卧的灯")
    assert ambiguous["ok"] is False and "请说明楼层" in ambiguous["reply"]
    f2 = parse(repo, "打开二层主卧的灯")
    assert f2["ok"] and ("power", True) in caps_of(f2, "light.f2.master")
    assert not any(c["deviceId"] == "light.master" for c in f2["commands"])


def test_out_of_range_values_rejected_instead_of_clamped(repo):
    bright = parse(repo, "把客厅灯亮度调到120%")
    assert bright["ok"] is False and "指令不合法" in bright["reply"]
    temp = parse(repo, "把客厅空调调到31度")
    assert temp["ok"] is False and "指令不合法" in temp["reply"]
    color = parse(repo, "把客厅灯色温调到9000K")
    assert color["ok"] is False and "指令不合法" in color["reply"]


def test_dangerous_operation_requires_confirmation_and_compound_is_atomic(repo):
    danger = parse(repo, "打开客厅灯并解锁玄关门锁")
    assert danger["ok"] and danger["needsConfirm"] is True
    assert ("lockState", "unlocked") in caps_of(danger, "lock.entry")

    bad = parse(repo, "打开客厅灯并把客厅空调调到99度")
    assert bad["ok"] is False and bad["commands"] == []


def test_sensor_queries_and_limits(repo):
    sensor = parse(repo, "打开客厅的温湿度传感器")
    assert sensor["ok"] is False and "只上报数据" in sensor["reply"]
    assert parse(repo, "" )["ok"] is False
    assert parse(repo, "开" * 201)["ok"] is False
    assert "过长" in parse(repo, "开" * 201)["reply"]


def test_llm_failure_and_invalid_action_fall_back_to_keyword(repo, monkeypatch):
    monkeypatch.setenv("SMART_HOME_LLM_URL", "http://llm.invalid/v1/chat")
    monkeypatch.setenv("SMART_HOME_LLM_API_KEY", "test-key")

    def boom(*args, **kwargs):
        raise OSError("network down")

    monkeypatch.setattr(nlp.urllib.request, "urlopen", boom)
    fallback = parse(repo, "打开客厅灯")
    assert fallback["ok"] and fallback["parser"] == "keyword"
    assert ("power", True) in caps_of(fallback, "light.living")

    monkeypatch.setattr(nlp, "_llm_intent", lambda repo, text: {
        "roomRef": "客厅", "deviceName": None, "deviceType": "light",
        "actions": [{"capability": "power", "value": True}],
    })
    llm_ok = parse(repo, "把那边打开一下")
    assert llm_ok["ok"] and llm_ok["parser"] == "llm"
    assert ("power", True) in caps_of(llm_ok, "light.living")

    # 大模型给出不存在的能力时回退到关键词解析
    monkeypatch.setattr(nlp, "_llm_intent", lambda repo, text: {
        "roomRef": "客厅", "deviceName": None, "deviceType": "light",
        "actions": [{"capability": "explode", "value": 1}],
    })
    recovered = parse(repo, "打开客厅灯")
    assert recovered["ok"] and recovered["parser"] == "keyword"
    assert ("power", True) in caps_of(recovered, "light.living")


def test_sensor_simulation_records_env_and_validates_bounds(client):
    assert client.post("/api/demo/switch", json={"mode": "full"}).status_code == 200
    res = client.post("/api/devices/thsensor.living/sensor",
                      json={"temperature": 31.5, "humidity": 76})
    assert res.status_code == 200
    env = client.get("/api/env/latest", params={"room_id": "R2"}).json()
    assert env["temperature"] == 31.5 and env["humidity"] == 76.0
    history = client.get("/api/env/history", params={"room_id": "R2"}).json()
    assert history[-1]["temperature"] == 31.5 and history[-1]["humidity"] == 76.0

    assert client.post("/api/devices/lux.living/sensor", json={"lux": -1}).status_code == 400
    assert client.post("/api/devices/lux.living/sensor", json={"lux": 200000}).status_code == 400
    assert client.post("/api/devices/lux.living/sensor", json={"lux": 120}).status_code == 200
    assert client.post("/api/env", json={"roomId": "R2", "temperature": 70,
                                         "humidity": 50}).status_code == 422
