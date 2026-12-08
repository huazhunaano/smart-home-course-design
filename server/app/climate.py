# -*- coding: utf-8 -*-
"""温控闭环：按滞回带判断是否需要动作，并记录每次决策。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from .config import load_config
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
    def __init__(self, repo, control):
        self.repo = repo
        self.control = control
        self.climate = ClimatePolicy()

    async def tick(self, season: str | None = None,
                   now: datetime | None = None) -> list[dict]:
        cfg = load_config(self.repo)
        climate_cfg = cfg.get("climate") or {}
        season = season or self.climate.season_of((now or datetime.now()).month)
        hysteresis = float(climate_cfg.get("hysteresis", 1.0))
        decisions: list[dict] = []
        for device in self.repo.list_devices():
            if device["type"] != "ac":
                continue
            env = self.repo.latest_env(device["roomId"])
            if env is None:
                continue
            indoor = float(env["temperature"])
            target = self.climate.target_temp(
                season, indoor, indoor, float(env["humidity"]), climate_cfg).target
            decision = decide(indoor, target, hysteresis, device["state"])
            for capability, value in decision.commands:
                await self.control.send({
                    "deviceId": device["id"], "capability": capability,
                    "value": value, "source": "system:climate",
                })
            item = {
                "ts": now_iso(), "deviceId": device["id"], "roomId": device["roomId"],
                "currentTemp": round(indoor, 1), "targetTemp": target,
                "action": decision.action, "reason": decision.reason,
            }
            self.repo.add_climate_decision(item)
            decisions.append(item)
        return decisions
