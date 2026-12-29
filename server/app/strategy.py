# -*- coding: utf-8 -*-
"""策略层：温控算法与四个场景规则；只产出命令集，不接触驱动。"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .config import DEFAULT_CONFIG
from .drivers import validate_value
from .errors import DomainError


@dataclass
class TempDecision:
    target: int
    reason: str
    hysteresis: float = 1.0


class ClimatePolicy:
    """按季节、室内外温度与湿度给出目标温度，供策略与界面展示依据。"""

    @staticmethod
    def season_of(month: int | None = None) -> str:
        m = month or datetime.now().month
        if m in (6, 7, 8, 9):
            return "summer"
        if m in (12, 1, 2):
            return "winter"
        return "mild"

    def target_temp(self, season: str, indoor: float, outdoor: float,
                    humidity: float, cfg: dict | None = None) -> TempDecision:
        c = {**DEFAULT_CONFIG["climate"], **(cfg or {})}
        if season == "summer":
            target = c["summerHotTarget"] if outdoor >= c["summerHotOutdoor"] else c["summerEcoTarget"]
            if humidity >= c["humidThreshold"]:
                target = c["summerHumidTarget"]
                reason = (f"夏季室外 {outdoor:.0f}℃、湿度 {humidity:.0f}%，"
                          f"下调到 {target}℃ 兼顾除湿体感")
            else:
                reason = (f"夏季室外 {outdoor:.0f}℃、室内 {indoor:.0f}℃，"
                          f"按 {c['summerHotTarget']}–{c['summerEcoTarget']}℃ 节能区间取值")
        elif season == "winter":
            target = c["winterColdTarget"] if outdoor <= c["winterColdOutdoor"] else c["winterEcoTarget"]
            reason = (f"冬季室外 {outdoor:.0f}℃，"
                      f"按 {c['winterColdTarget']}–{c['winterEcoTarget']}℃ 采暖区间取值")
        else:
            target = c["mildTarget"]
            reason = f"过渡季室内 {indoor:.0f}℃，取 {target}℃ 中性舒适值并优先自然通风"
        return TempDecision(target=target, reason=reason,
                            hysteresis=float(c.get("hysteresis", 1.0)))


@dataclass
class SceneContext:
    season: str
    indoor: float
    outdoor: float
    humidity: float
    presence: str = "any"
    now: datetime | None = None
    manual_overrides: set | None = None


def _minutes(value: str) -> int:
    hour, minute = value.split(":")
    return int(hour) * 60 + int(minute)


def _within_time(now: datetime, time_range: list[str]) -> bool:
    start, end = _minutes(time_range[0]), _minutes(time_range[1])
    current = now.hour * 60 + now.minute
    if start == end:
        return True
    if start < end:
        return start <= current < end
    return current >= start or current < end


def check_conditions(cond: dict | None, ctx: SceneContext) -> tuple[bool, str]:
    """返回 (是否允许执行, 不满足时的可读原因)。"""
    if not cond:
        return True, ""
    seasons = cond.get("seasons")
    if seasons and ctx.season not in seasons:
        return False, f"当前季节「{ctx.season}」不在允许范围 {'/'.join(seasons)}"
    presence = cond.get("presence", "any")
    if presence == "anyone" and ctx.presence != "anyone":
        return False, "场景要求有人在家，当前判定为无人"
    if presence == "nobody" and ctx.presence != "nobody":
        return False, "场景要求无人在家，当前判定为有人"
    time_range = cond.get("timeRange")
    if time_range and ctx.now is not None and not _within_time(ctx.now, time_range):
        return False, f"当前时间 {ctx.now:%H:%M} 不在允许时段 {time_range[0]}–{time_range[1]}"
    checks = (("minTemp", ctx.indoor, ">=", "室内温度"), ("maxTemp", ctx.indoor, "<=", "室内温度"),
              ("minHumidity", ctx.humidity, ">=", "湿度"), ("maxHumidity", ctx.humidity, "<=", "湿度"))
    for key, value, op, label in checks:
        limit = cond.get(key)
        if limit is None:
            continue
        if (op == ">=" and value < limit) or (op == "<=" and value > limit):
            return False, f"{label} {value:.1f} 不满足 {op} {limit}"
    return True, ""


class SceneStrategy:
    """场景基类：子类只实现 plan()，统一过滤手动接管的设备。"""

    scene_id = ""

    def __init__(self, repo, config: dict | None = None):
        self.repo = repo
        self.devices = {d["id"]: d for d in repo.list_devices()}
        self.config = config or DEFAULT_CONFIG
        self.climate = ClimatePolicy()

    def _devices(self, typ: str, room: str | None = None):
        return [d for d in self.devices.values() if d["type"] == typ and (room is None or d["roomId"] == room)]

    def _cmd(self, device, cap, value, delay: float | None = None) -> dict:
        plan = {"deviceId": device["id"], "capability": cap, "value": value}
        if delay:
            plan["delay"] = delay
        return plan

    def climate_decision(self, ctx: SceneContext) -> TempDecision | None:
        if self.scene_id not in ("home", "sleep"):
            return None
        return self.climate.target_temp(ctx.season, ctx.indoor, ctx.outdoor, ctx.humidity,
                                        self.config.get("climate"))

    def evaluate(self, ctx: SceneContext) -> list[dict]:
        override = ctx.manual_overrides or set()
        plans = self.plan(ctx)
        return [c for c in plans if c["deviceId"] not in override]

    def plan(self, ctx: SceneContext) -> list[dict]:
        raise NotImplementedError


class HomeScene(SceneStrategy):
    scene_id = "home"

    def plan(self, ctx):
        decision = self.climate.target_temp(ctx.season, ctx.indoor, ctx.outdoor, ctx.humidity,
                                            self.config.get("climate"))
        plans = []
        for dev in self._devices("light"):
            if dev["roomId"] in ("R1", "R2", "R3", "R10"):
                plans.append(self._cmd(dev, "power", True))
                plans.append(self._cmd(dev, "brightness", 70 if dev["roomId"] != "R1" else 60))
        # 回家只开启客厅空调（一层 R2 / 二层起居室 R10），避免无人房间全部开机。
        for dev in self._devices("ac"):
            if dev["roomId"] not in ("R2", "R10"):
                continue
            plans.append(self._cmd(dev, "power", True))
            if ctx.season == "mild":
                # 过渡季不制热也不制冷，改用送风与自然通风。
                plans.append(self._cmd(dev, "mode", "fan"))
                plans.append(self._cmd(dev, "fanSpeed", "mid"))
            else:
                plans.append(self._cmd(dev, "mode", "cool" if ctx.season == "summer" else "heat"))
                plans.append(self._cmd(dev, "targetTemp", decision.target))
        for dev in self._devices("curtain"):
            if dev["roomId"] in ("R2", "R10"):
                plans.append(self._cmd(dev, "position", 100))
        for dev in self._devices("ricecooker"):
            plans.append(self._cmd(dev, "power", True))
            plans.append(self._cmd(dev, "mode", "cook"))
        for dev in self._devices("waterheater"):
            plans.append(self._cmd(dev, "power", True, delay=1))
            plans.append(self._cmd(dev, "targetTemp", 45))
        return plans


class AwayScene(SceneStrategy):
    scene_id = "away"

    def plan(self, ctx):
        plans = []
        for dev in self._devices("light"):
            plans.append(self._cmd(dev, "power", False))
        for dev in self._devices("ac"):
            plans.append(self._cmd(dev, "power", False))
        for dev in self._devices("hood") + self._devices("ricecooker") + self._devices("tv") + self._devices("purifier"):
            plans.append(self._cmd(dev, "power", False))
        for dev in self._devices("curtain"):
            plans.append(self._cmd(dev, "position", 50))
        for dev in self._devices("lock"):
            plans.append(self._cmd(dev, "lockState", "locked"))
        for dev in self._devices("waterheater"):
            plans.append(self._cmd(dev, "power", False))
        for dev in self._devices("robot"):
            plans.append(self._cmd(dev, "power", True))
            plans.append(self._cmd(dev, "mode", "clean"))
        return plans


class SleepScene(SceneStrategy):
    scene_id = "sleep"

    def plan(self, ctx):
        decision = self.climate.target_temp(ctx.season, ctx.indoor, ctx.outdoor, ctx.humidity,
                                            self.config.get("climate"))
        plans = []
        for dev in self._devices("light"):
            plans.append(self._cmd(dev, "power", False))
        for dev in self._devices("curtain"):
            plans.append(self._cmd(dev, "position", 0))
        # 睡眠只开启主卧空调（一层 R5 / 二层 R11），不启动客厅与次卧。
        for dev in self._devices("ac"):
            if dev["roomId"] not in ("R5", "R11"):
                continue
            plans.append(self._cmd(dev, "power", True))
            if ctx.season == "mild":
                plans.append(self._cmd(dev, "mode", "fan"))
            else:
                plans.append(self._cmd(dev, "mode", "cool" if ctx.season == "summer" else "heat"))
                plans.append(self._cmd(dev, "targetTemp", decision.target))
            plans.append(self._cmd(dev, "fanSpeed", "low"))
        for dev in self._devices("purifier"):
            plans.append(self._cmd(dev, "power", True))
            plans.append(self._cmd(dev, "mode", "sleep"))
        for dev in self._devices("hood"):
            plans.append(self._cmd(dev, "power", False))
        return plans


class NightScene(SceneStrategy):
    scene_id = "night"

    def plan(self, ctx):
        plans = []
        for dev in self._devices("light", "R7"):
            plans.append(self._cmd(dev, "power", True))
            plans.append(self._cmd(dev, "brightness", 20))
        for dev in self._devices("light", "R8"):
            plans.append(self._cmd(dev, "power", True))
            plans.append(self._cmd(dev, "brightness", 30))
        for dev in self._devices("ac", "R7"):
            plans.append(self._cmd(dev, "fanSpeed", "low"))
        return plans


class ConfiguredScene(SceneStrategy):
    """配置化自定义场景：动作集来自 app_config.customScenes。"""

    def __init__(self, repo, scene_id: str, item: dict, config: dict | None = None):
        super().__init__(repo, config)
        self.scene_id = scene_id
        self.item = item

    def plan(self, ctx):
        plans = []
        for action in self.item.get("actions", []):
            item = {"deviceId": action["deviceId"], "capability": action["capability"],
                    "value": action.get("value")}
            if action.get("delay"):
                item["delay"] = float(action["delay"])
            plans.append(item)
        return plans


STRATEGIES = {
    "home": HomeScene,
    "away": AwayScene,
    "sleep": SleepScene,
    "night": NightScene,
}


def build_strategy(repo, scene_id: str, cfg: dict) -> SceneStrategy | None:
    cls = STRATEGIES.get(scene_id)
    if cls is not None:
        return cls(repo, cfg)
    item = (cfg.get("customScenes") or {}).get(scene_id)
    if not item:
        return None
    for idx, action in enumerate(item.get("actions", []), start=1):
        device = repo.get_device(action["deviceId"])
        if device is None:
            raise DomainError("CONFIG_INVALID",
                              f"自定义场景「{item.get('name', scene_id)}」第 {idx} 条动作设备不存在", 400)
        ok, code, detail = validate_value(device["type"], action["capability"], action.get("value"))
        if not ok:
            raise DomainError("CONFIG_INVALID",
                              f"自定义场景第 {idx} 条动作不合法：{detail or code}", 400)
    return ConfiguredScene(repo, scene_id, item, cfg)
