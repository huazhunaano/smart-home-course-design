# -*- coding: utf-8 -*-
"""温控与环境自适应闭环：手动接管、无人关闭、高湿除湿、低照度开灯与滞回温控。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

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
                return info
        except Exception:
            pass
        return {"available": False}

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
            env = self.repo.latest_env(room_id)
            presence_devs = [d for d in room_devices if d["type"] == "presence"]
            occupied = True
            idle_seconds = 0
            if presence_devs:
                occupied = any(bool(d["state"].get("presence")) for d in presence_devs)
                idle_seconds = max(int(d["state"].get("idleSec") or 0) for d in presence_devs)
            acted: set[str] = set()

            # 规则 1（优先级最高）：长时间无人自动关闭，并阻止其他规则在空房间启动设备。
            if (auto_enabled and auto_cfg.get("autoOffUnoccupied") and presence_devs
                    and not occupied and idle_seconds >= int(auto_cfg["unoccupiedIdleSec"])):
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

            # 规则 3：低照度且有人时自动开灯；光照回升后仅关闭由自动规则打开且仍为自动来源的灯。
            if auto_enabled and auto_cfg.get("autoLight"):
                lux_devs = [d for d in room_devices if d["type"] == "lux"]
                lights = [d for d in room_devices if d["type"] == "light" and d["id"] not in manual]
                if lux_devs and lights:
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
