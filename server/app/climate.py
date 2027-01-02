# -*- coding: utf-8 -*-
"""温控与环境自适应闭环：手动接管、无人关闭、高湿除湿、低照度开灯与滞回温控。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone

from . import weather
from .config import DEFAULT_CONFIG, load_config
from .repository import now_iso
from .strategy import ClimatePolicy


@dataclass
class ActionDecision:
    action: str
    reason: str
    commands: list[tuple[str, object]] = field(default_factory=list)


def decide(current: float, target: float, hysteresis: float, state: dict) -> ActionDecision:
    """滞回判定：差值绝对值 ≤ hysteresis 时保持，不重复下发开关命令。"""
    diff = round(float(current) - float(target), 2)
    if abs(diff) <= hysteresis:
        return ActionDecision(
            "hold",
            f"当前 {current:.1f}℃ 与目标 {target}℃ 差值 {diff:+.1f}℃，"
            f"在 {hysteresis:.1f}℃ 滞回带内，保持现状",
        )
    if diff > 0:
        action, mode = "cool", "cool"
        reason = f"当前 {current:.1f}℃ 高于目标 {target}℃ 超过 {hysteresis:.1f}℃，启动制冷"
    else:
        action, mode = "heat", "heat"
        reason = f"当前 {current:.1f}℃ 低于目标 {target}℃ 超过 {hysteresis:.1f}℃，启动制热"
    commands: list[tuple[str, object]] = []
    if state.get("power") is not True:
        commands.append(("power", True))
    if state.get("mode") != mode:
        commands.append(("mode", mode))
    if state.get("targetTemp") != target:
        commands.append(("targetTemp", int(target)))
    if not commands:
        return ActionDecision("hold", f"{reason}；设备已处于目标状态，无需重复下发")
    return ActionDecision(action, reason, commands)


def parse_ts(value: object) -> datetime | None:
    """解析 ISO 时间戳；无时区时按本机时区处理，解析失败返回 None。"""
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.astimezone()
    return parsed


def env_stale_seconds(climate_cfg: dict | None) -> int:
    """环境采样超过该秒数视为过期（默认采样周期 30s 时为 300s）。"""
    sample = int((climate_cfg or {}).get("sampleSeconds", 30))
    return max(sample * 10, 300)


class ClimateLoop:
    def __init__(self, repo, control, weather_provider=None):
        self.repo = repo
        self.control = control
        self.climate = ClimatePolicy()
        self.weather_provider = weather_provider or (
            lambda settings=None: weather.get_outdoor(settings=settings))

    def _outdoor(self, settings: dict | None = None) -> dict:
        try:
            info = self.weather_provider(settings=settings)
            if isinstance(info, dict) and info.get("available") and info.get("temperature") is not None:
                temp = float(info["temperature"])
                if -60.0 <= temp <= 60.0:
                    return info
        except Exception:
            pass
        return {"available": False}

    @staticmethod
    def _age_seconds(value: object, now: datetime) -> float | None:
        parsed = parse_ts(value)
        if parsed is None:
            return None
        reference = now if now.tzinfo else now.astimezone()
        return (reference - parsed).total_seconds()

    def sample_sensors(self, now: datetime | None = None) -> int:
        """把在线温湿度传感器的当前值补记为环境采样。

        采样值变化，或最近一条采样距上次心跳（默认 2 分钟）已过时才会写入，
        避免采样表无意义膨胀，同时保证自动策略读取到的是新鲜读数。
        返回新增采样条数。
        """
        cfg = load_config(self.repo)
        climate_cfg = cfg.get("climate") or {}
        heartbeat = max(int(climate_cfg.get("sampleSeconds", 30)) * 4, 120)
        reference = now or datetime.now(timezone.utc).astimezone()
        by_room: dict[str, list[dict]] = {}
        for device in self.repo.list_devices():
            if device["type"] == "thsensor":
                by_room.setdefault(device["roomId"], []).append(device)
        added = 0
        for room_id, sensors in by_room.items():
            values = []
            for sensor in sensors:
                state = sensor["state"]
                if state.get("online", True) is False:
                    continue
                temp, hum = state.get("temperature"), state.get("humidity")
                if not isinstance(temp, (int, float)) or isinstance(temp, bool):
                    continue
                if not isinstance(hum, (int, float)) or isinstance(hum, bool):
                    continue
                if not (-20 <= float(temp) <= 60) or not (0 <= float(hum) <= 100):
                    continue
                values.append((float(temp), float(hum)))
            if not values:
                continue
            temp = round(sum(v[0] for v in values) / len(values), 1)
            hum = round(sum(v[1] for v in values) / len(values), 1)
            latest = self.repo.latest_env(room_id)
            if latest is not None:
                age = self._age_seconds(latest.get("ts"), reference)
                changed = (abs(float(latest["temperature"]) - temp) >= 0.1
                           or abs(float(latest["humidity"]) - hum) >= 0.5)
                if not changed and (age is not None and age < heartbeat):
                    continue
            self.repo.add_env(room_id, temp, hum)
            added += 1
        return added

    async def tick(self, season: str | None = None,
                   now: datetime | None = None) -> list[dict]:
        cfg = load_config(self.repo)
        climate_cfg = cfg.get("climate") or {}
        auto_cfg = {**DEFAULT_CONFIG["automation"], **(cfg.get("automation") or {})}
        season = season or self.climate.season_of((now or datetime.now()).month)
        hysteresis = float(climate_cfg.get("hysteresis", 1.0))
        outdoor_info = self._outdoor(cfg.get("weather"))
        outdoor = float(outdoor_info["temperature"]) if outdoor_info.get("available") else None
        manual = self.repo.manual_override_devices(
            int(auto_cfg.get("manualOverrideSeconds", 1800)))
        stale_limit = env_stale_seconds(climate_cfg)
        reference = now or datetime.now(timezone.utc).astimezone()
        devices = self.repo.list_devices()
        by_room: dict[str, list[dict]] = {}
        for device in devices:
            by_room.setdefault(device["roomId"], []).append(device)

        decisions: list[dict] = []
        auto_enabled = bool(auto_cfg.get("enabled", True))

        async def send(device_id: str, capability: str, value, source: str) -> None:
            await self.control.send({
                "deviceId": device_id, "capability": capability,
                "value": value, "source": source,
            })

        def record(device: dict, room_id: str, rule: str, action: str, reason: str) -> dict:
            item = {"ts": now_iso(), "deviceId": device["id"], "roomId": room_id,
                    "rule": rule, "action": action, "reason": reason}
            self.repo.add_automation_decision(item)
            return item

        def _off(d: dict) -> bool:
            return d["state"].get("power") is True

        for room_id, room_devices in by_room.items():
            # 房间环境以最新采样为准：温湿度传感器全部离线或采样过期时视为无有效环境数据。
            sensors = [d for d in room_devices if d["type"] == "thsensor"]
            env = None
            if not sensors or any(d["state"].get("online", True) for d in sensors):
                candidate = self.repo.latest_env(room_id)
                if candidate is not None:
                    age = self._age_seconds(candidate.get("ts"), reference)
                    if age is not None and age <= stale_limit:
                        env = candidate
            presence_devs = [d for d in room_devices if d["type"] == "presence"]
            online_presence = [d for d in presence_devs if d["state"].get("online", True)]
            presence_known = bool(online_presence) if presence_devs else True
            occupied = True
            idle_seconds = 0
            if presence_devs:
                occupied = any(bool(d["state"].get("presence")) for d in online_presence)
                idle_seconds = max((int(d["state"].get("idleSec") or 0)
                                    for d in online_presence), default=0)
            acted: set[str] = set()

            # 规则 1（优先级最高）：长时间无人自动关闭，并阻止其他规则在空房间启动设备。
            if (auto_enabled and auto_cfg.get("autoOffUnoccupied") and presence_known
                    and presence_devs and not occupied
                    and idle_seconds >= int(auto_cfg["unoccupiedIdleSec"])):
                for d in room_devices:
                    if d["type"] not in ("light", "ac", "purifier", "tv", "hood"):
                        continue
                    if d["id"] in manual or not _off(d):
                        continue
                    await send(d["id"], "power", False, "auto:idle")
                    record(d, room_id, "unoccupied", "off",
                           f"房间无人已 {idle_seconds} 秒，自动关闭「{d['name']}」")
                    acted.add(d["id"])
                continue

            # 规则 2：高湿自动除湿（空调 dry 模式），低湿回差后停止；优先于温控，避免模式冲突。
            if auto_enabled and auto_cfg.get("autoDehumidify") and env:
                humidity = float(env["humidity"])
                threshold = float(auto_cfg["dehumidifyHumidity"])
                hyst = float(auto_cfg["dehumidifyHysteresis"])
                acs = [d for d in room_devices if d["type"] == "ac" and d["id"] not in manual]
                if humidity >= threshold:
                    for ac in acs:
                        commands = []
                        if ac["state"].get("power") is not True:
                            commands.append(("power", True))
                        if ac["state"].get("mode") != "dry":
                            commands.append(("mode", "dry"))
                        for cap, val in commands:
                            await send(ac["id"], cap, val, "auto:humidity")
                        if commands:
                            record(ac, room_id, "humidity", "dehumidify",
                                   f"湿度 {humidity:.0f}% ≥ {threshold:.0f}%，启动除湿「{ac['name']}」")
                        acted.add(ac["id"])
                elif humidity <= threshold - hyst:
                    for ac in acs:
                        if ac["id"] in acted:
                            continue
                        if _off(ac) and ac["state"].get("mode") == "dry":
                            await send(ac["id"], "power", False, "auto:humidity")
                            record(ac, room_id, "humidity", "stop",
                                   f"湿度 {humidity:.0f}% 已低于 {threshold - hyst:.0f}%，停止除湿「{ac['name']}」")
                            acted.add(ac["id"])
                else:
                    # 滞回带内：自动开启的除湿空调保持 dry，避免被温控规则改回制冷/制热。
                    for ac in acs:
                        if (ac["state"].get("power") is True and ac["state"].get("mode") == "dry"
                                and self.repo.last_state_source(ac["id"]) == "auto:humidity"):
                            acted.add(ac["id"])

            # 规则 3：低照度且有人时自动开灯；光照回升后仅关闭由自动规则打开且仍为自动来源的灯。
            if auto_enabled and auto_cfg.get("autoLight"):
                lux_devs = [d for d in room_devices
                            if d["type"] == "lux" and d["state"].get("online", True)]
                lights = [d for d in room_devices if d["type"] == "light" and d["id"] not in manual]
                if lux_devs and lights and presence_known:
                    lux = min(float(d["state"].get("lux") or 0) for d in lux_devs)
                    threshold = float(auto_cfg["lightLuxThreshold"])
                    hyst = float(auto_cfg["lightHysteresis"])
                    if occupied and lux < threshold:
                        for light in lights:
                            if light["id"] in acted or _off(light):
                                continue
                            await send(light["id"], "power", True, "auto:light")
                            if "brightness" in light["capabilities"] \
                                    and light["state"].get("brightness") != 70:
                                await send(light["id"], "brightness", 70, "auto:light")
                            record(light, room_id, "light", "on",
                                   f"光照 {lux:.0f} lx 低于 {threshold:.0f} lx 且有人，自动开灯「{light['name']}」")
                            acted.add(light["id"])
                    elif occupied and lux > threshold + hyst:
                        for light in lights:
                            if light["id"] in acted or not _off(light):
                                continue
                            if self.repo.last_state_source(light["id"]) == "auto:light":
                                await send(light["id"], "power", False, "auto:light")
                                record(light, room_id, "light", "off",
                                       f"光照 {lux:.0f} lx 高于 {threshold + hyst:.0f} lx，关闭自动开启的「{light['name']}」")
                                acted.add(light["id"])

            # 规则 4：温控闭环（跳过手动接管、除湿/无人/自动灯已占用的设备）。
            for device in room_devices:
                if device["type"] != "ac" or device["id"] in manual or device["id"] in acted:
                    continue
                if env is None:
                    continue
                indoor = float(env["temperature"])
                outdoor_value = outdoor if outdoor is not None else indoor
                policy = self.climate.target_temp(
                    season, indoor, outdoor_value, float(env["humidity"]), climate_cfg)
                decision = decide(indoor, policy.target, hysteresis, device["state"])
                for capability, value in decision.commands:
                    await send(device["id"], capability, value, "system:climate")
                reason = f"{decision.reason}；{policy.reason}"
                item = {
                    "ts": now_iso(), "deviceId": device["id"], "roomId": device["roomId"],
                    "currentTemp": round(indoor, 1), "targetTemp": policy.target,
                    "action": decision.action, "reason": reason,
                    "outdoor": outdoor_value, "outdoorEstimated": outdoor is None,
                }
                self.repo.add_climate_decision(item)
                if decision.commands:
                    record(device, room_id, "climate", decision.action, reason)
                decisions.append({k: v for k, v in item.items()
                                  if k not in ("outdoor", "outdoorEstimated")})
        return decisions
