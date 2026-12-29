# -*- coding: utf-8 -*-
"""运行配置：默认值、合并、校验与持久化编排。

配置以顶层键（climate / sceneConditions / customScenes / logs）分别存储，
修改立即生效并通过审计表记录旧值→新值；敏感信息（口令、密钥）只走环境变量。
"""
from __future__ import annotations

import copy
import os
import re

from .errors import DomainError

SCENE_IDS = ("home", "away", "sleep", "night")
SEASONS = ("summer", "winter", "mild")
PRESENCE = ("any", "anyone", "nobody")
CUSTOM_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{1,31}$")

DEFAULT_CONFIG: dict = {
    "climate": {
        "summerHotOutdoor": 30.0,
        "summerHotTarget": 26,
        "summerEcoTarget": 27,
        "summerHumidTarget": 25,
        "humidThreshold": 70.0,
        "winterColdOutdoor": 5.0,
        "winterColdTarget": 20,
        "winterEcoTarget": 21,
        "mildTarget": 24,
        "hysteresis": 1.0,
        "sampleSeconds": 30,
    },
    "sceneConditions": {
        "home": {"presence": "any", "timeRange": None, "seasons": list(SEASONS)},
        "away": {"presence": "nobody", "timeRange": None, "seasons": list(SEASONS)},
        "sleep": {"presence": "any", "timeRange": None,
                  "seasons": list(SEASONS)},
        "night": {"presence": "any", "timeRange": ["21:00", "07:00"],
                  "seasons": list(SEASONS)},
    },
    "weather": {
        "city": os.environ.get("SMART_HOME_WEATHER_CITY", "上海"),
        "latitude": float(os.environ.get("SMART_HOME_WEATHER_LAT", 31.2304)),
        "longitude": float(os.environ.get("SMART_HOME_WEATHER_LON", 121.4737)),
    },
    "automation": {
        "enabled": True,
        "autoLight": True,
        "lightLuxThreshold": 80,
        "lightHysteresis": 20,
        "autoDehumidify": True,
        "dehumidifyHumidity": 70.0,
        "dehumidifyHysteresis": 5.0,
        "autoOffUnoccupied": True,
        "unoccupiedIdleSec": 300,
        "manualOverrideSeconds": 1800,
    },
    "customScenes": {},
    "logs": {"retentionDays": 7, "maxRows": 100000},
}

DEFAULT_CONDITIONS = DEFAULT_CONFIG["sceneConditions"]["home"]


def _deep_merge(base: dict, patch: dict) -> dict:
    out = copy.deepcopy(base)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


def load_config(repo) -> dict:
    """默认配置与数据库中的覆盖值合并，读取失败时退回默认值。"""
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    for key, value in repo.list_config().items():
        if key in cfg and isinstance(cfg[key], dict) and isinstance(value, dict):
            cfg[key] = _deep_merge(cfg[key], value)
        else:
            cfg[key] = copy.deepcopy(value)
    return cfg


def _number(value, field: str, lo: float, hi: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise DomainError("CONFIG_INVALID", f"{field} 必须是数字", 400)
    if not (lo <= float(value) <= hi):
        raise DomainError("CONFIG_INVALID", f"{field} 需在 {lo}–{hi} 之间", 400)
    return float(value)


def _validate_conditions(cond: dict, label: str) -> None:
    if not isinstance(cond, dict):
        raise DomainError("CONFIG_INVALID", f"{label} 必须是对象", 400)
    if "presence" in cond and cond["presence"] not in PRESENCE:
        raise DomainError("CONFIG_INVALID", f"{label}.presence 只能取 {'/'.join(PRESENCE)}", 400)
    seasons = cond.get("seasons")
    if seasons is not None:
        if not isinstance(seasons, list) or any(s not in SEASONS for s in seasons):
            raise DomainError("CONFIG_INVALID", f"{label}.seasons 只能包含 {SEASONS}", 400)
    tr = cond.get("timeRange")
    if tr is not None:
        if (not isinstance(tr, list) or len(tr) != 2
                or any(not isinstance(t, str) or not re.match(r"^\d{2}:\d{2}$", t) for t in tr)):
            raise DomainError("CONFIG_INVALID", f"{label}.timeRange 应为 ['HH:MM','HH:MM']", 400)


def validate_patch(patch: dict) -> None:
    if not isinstance(patch, dict) or not patch:
        raise DomainError("CONFIG_INVALID", "配置不能为空", 400)
    unknown = set(patch) - set(DEFAULT_CONFIG)
    if unknown:
        raise DomainError("CONFIG_INVALID", f"未知配置项：{', '.join(sorted(unknown))}", 400)

    if "climate" in patch:
        climate = patch["climate"]
        if not isinstance(climate, dict):
            raise DomainError("CONFIG_INVALID", "climate 必须是对象", 400)
        ranges = {
            "summerHotOutdoor": (20, 45), "summerHotTarget": (16, 30),
            "summerEcoTarget": (16, 30), "summerHumidTarget": (16, 30),
            "humidThreshold": (0, 100), "winterColdOutdoor": (-20, 25),
            "winterColdTarget": (16, 30), "winterEcoTarget": (16, 30),
            "mildTarget": (16, 30), "hysteresis": (0, 5), "sampleSeconds": (5, 3600),
        }
        for key, value in climate.items():
            if key not in ranges:
                raise DomainError("CONFIG_INVALID", f"未知温控项：{key}", 400)
            _number(value, f"climate.{key}", *ranges[key])

    if "sceneConditions" in patch:
        conds = patch["sceneConditions"]
        if not isinstance(conds, dict):
            raise DomainError("CONFIG_INVALID", "sceneConditions 必须是对象", 400)
        for sid, cond in conds.items():
            if sid not in SCENE_IDS:
                raise DomainError("CONFIG_INVALID", f"未知场景条件：{sid}", 400)
            _validate_conditions(cond, f"sceneConditions.{sid}")

    if "customScenes" in patch:
        scenes = patch["customScenes"]
        if not isinstance(scenes, dict):
            raise DomainError("CONFIG_INVALID", "customScenes 必须是对象", 400)
        for sid, item in scenes.items():
            if sid in SCENE_IDS or not CUSTOM_ID_RE.match(sid):
                raise DomainError("CONFIG_INVALID", f"自定义场景 ID 不合法：{sid}", 400)
            if not isinstance(item, dict):
                raise DomainError("CONFIG_INVALID", f"自定义场景 {sid} 必须是对象", 400)
            name = item.get("name")
            if not isinstance(name, str) or not name.strip():
                raise DomainError("CONFIG_INVALID", f"自定义场景 {sid} 缺少名称", 400)
            actions = item.get("actions")
            if not isinstance(actions, list) or not actions:
                raise DomainError("CONFIG_INVALID", f"自定义场景 {sid} 至少需要 1 条动作", 400)
            for idx, action in enumerate(actions, start=1):
                if not isinstance(action, dict) or not action.get("deviceId") or not action.get("capability"):
                    raise DomainError("CONFIG_INVALID",
                                      f"自定义场景 {sid} 第 {idx} 条动作缺少 deviceId/capability", 400)
                delay = action.get("delay")
                if delay is not None and (isinstance(delay, bool)
                                          or not isinstance(delay, (int, float))
                                          or not (0 <= float(delay) <= 60)):
                    raise DomainError("CONFIG_INVALID",
                                      f"自定义场景 {sid} 第 {idx} 条动作 delay 需在 0–60 秒", 400)
            _validate_conditions(item.get("conditions") or {}, f"customScenes.{sid}.conditions")

    if "weather" in patch:
        weather = patch["weather"]
        if not isinstance(weather, dict):
            raise DomainError("CONFIG_INVALID", "weather 必须是对象", 400)
        if "city" in weather:
            city = weather["city"]
            if not isinstance(city, str) or not city.strip() or len(city.strip()) > 40:
                raise DomainError("CONFIG_INVALID", "weather.city 需为 1–40 个字符", 400)
        if "latitude" in weather:
            _number(weather["latitude"], "weather.latitude", -90, 90)
        if "longitude" in weather:
            _number(weather["longitude"], "weather.longitude", -180, 180)
        unknown = set(weather) - {"city", "latitude", "longitude"}
        if unknown:
            raise DomainError("CONFIG_INVALID", f"未知天气配置：{', '.join(sorted(unknown))}", 400)

    if "automation" in patch:
        auto = patch["automation"]
        if not isinstance(auto, dict):
            raise DomainError("CONFIG_INVALID", "automation 必须是对象", 400)
        bool_keys = ("enabled", "autoLight", "autoDehumidify", "autoOffUnoccupied")
        ranges = {
            "lightLuxThreshold": (0, 2000), "lightHysteresis": (0, 500),
            "dehumidifyHumidity": (0, 100), "dehumidifyHysteresis": (0, 50),
            "unoccupiedIdleSec": (0, 86400), "manualOverrideSeconds": (0, 86400),
        }
        for key, value in auto.items():
            if key in bool_keys:
                if not isinstance(value, bool):
                    raise DomainError("CONFIG_INVALID", f"automation.{key} 必须是布尔值", 400)
                continue
            if key not in ranges:
                raise DomainError("CONFIG_INVALID", f"未知自动化配置：{key}", 400)
            _number(value, f"automation.{key}", *ranges[key])

    if "logs" in patch:
        logs = patch["logs"]
        if not isinstance(logs, dict):
            raise DomainError("CONFIG_INVALID", "logs 必须是对象", 400)
        if "retentionDays" in logs:
            days = logs["retentionDays"]
            if isinstance(days, bool) or not isinstance(days, int) or not (0 <= days <= 3650):
                raise DomainError("CONFIG_INVALID", "logs.retentionDays 需为 0–3650 的整数", 400)
        if "maxRows" in logs:
            rows = logs["maxRows"]
            if isinstance(rows, bool) or not isinstance(rows, int) or not (100 <= rows <= 10000000):
                raise DomainError("CONFIG_INVALID", "logs.maxRows 需为 100–10000000 的整数", 400)


def update_config(repo, patch: dict, actor: str = "owner") -> tuple[dict, list[str]]:
    """校验并逐顶层键写入，返回新配置与发生变化的键。"""
    validate_patch(patch)
    current = load_config(repo)
    changed: list[str] = []
    for key, value in patch.items():
        old = current[key]
        merged = _deep_merge(old, value) if isinstance(old, dict) and isinstance(value, dict) else value
        if merged != old:
            repo.set_config(key, merged, actor)
            current[key] = merged
            changed.append(key)
    return current, changed


def scene_condition(cfg: dict, scene_id: str) -> dict:
    if scene_id in cfg.get("sceneConditions", {}):
        return cfg["sceneConditions"][scene_id]
    custom = cfg.get("customScenes", {}).get(scene_id) or {}
    return custom.get("conditions") or dict(DEFAULT_CONDITIONS)
