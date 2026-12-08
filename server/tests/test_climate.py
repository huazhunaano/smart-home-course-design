# -*- coding: utf-8 -*-
from app.climate import decide


def test_hysteresis_band_holds():
    state = {"power": True, "mode": "cool", "targetTemp": 26}
    assert decide(25.5, 26, 1.0, state).action == "hold"
    assert decide(26.5, 26, 1.0, state).action == "hold"
    assert decide(26.0, 26, 1.0, state).commands == []


def test_out_of_band_starts_cooling_or_heating():
    off = {"power": False, "mode": "cool", "targetTemp": 28}
    cool = decide(30.0, 26, 1.0, off)
    assert cool.action == "cool"
    assert ("power", True) in cool.commands and ("targetTemp", 26) in cool.commands

    heat = decide(22.0, 26, 1.0, off)
    assert heat.action == "heat"
    assert ("mode", "heat") in heat.commands


def test_already_satisfied_state_does_not_repeat_commands():
    state = {"power": True, "mode": "cool", "targetTemp": 26}
    result = decide(29.0, 26, 1.0, state)
    assert result.action == "hold" and result.commands == []
    assert "无需重复下发" in result.reason
