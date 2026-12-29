# -*- coding: utf-8 -*-
import pytest

from app.repository import Repository
from app.strategy import ClimatePolicy, HomeScene, SceneContext, SleepScene


@pytest.fixture()
def repo(tmp_path):
    return Repository(str(tmp_path / "strategy.db"))


def ac_modes(plans: list[dict]) -> list[str]:
    return [p["value"] for p in plans
            if p["capability"] == "mode" and p["deviceId"].startswith("ac.")]


@pytest.mark.parametrize("scene_cls", [HomeScene, SleepScene])
def test_mild_season_uses_fan_not_heat(repo, scene_cls):
    ctx = SceneContext(season="mild", indoor=24, outdoor=24, humidity=50)
    modes = ac_modes(scene_cls(repo).evaluate(ctx))
    assert modes and set(modes) == {"fan"}


@pytest.mark.parametrize("scene_cls", [HomeScene, SleepScene])
def test_summer_season_cools(repo, scene_cls):
    ctx = SceneContext(season="summer", indoor=30, outdoor=34, humidity=60)
    assert set(ac_modes(scene_cls(repo).evaluate(ctx))) == {"cool"}


@pytest.mark.parametrize("scene_cls", [HomeScene, SleepScene])
def test_winter_season_heats(repo, scene_cls):
    ctx = SceneContext(season="winter", indoor=12, outdoor=3, humidity=40)
    assert set(ac_modes(scene_cls(repo).evaluate(ctx))) == {"heat"}


def test_mild_target_is_neutral():
    assert ClimatePolicy().target_temp("mild", 22, 22, 50).target == 24


def test_home_and_sleep_limit_air_conditioners_to_expected_rooms(repo):
    ctx = SceneContext(season="summer", indoor=30, outdoor=34, humidity=60)
    home_acs = {p["deviceId"] for p in HomeScene(repo).evaluate(ctx)
                if p["deviceId"].startswith("ac.") and p["capability"] == "power"}
    assert home_acs == {"ac.living", "ac.f2.lounge"}
    sleep_acs = {p["deviceId"] for p in SleepScene(repo).evaluate(ctx)
                 if p["deviceId"].startswith("ac.") and p["capability"] == "power"}
    assert sleep_acs == {"ac.master", "ac.f2.master"}
