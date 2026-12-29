# -*- coding: utf-8 -*-
"""室外天气：通过 Open-Meteo 免费接口获取真实室外温度与湿度（无 API Key）。

数据许可与署名：Open-Meteo（CC BY 4.0，https://open-meteo.com/）。
环境变量可覆盖城市/经纬度；网络不可用时回退到最近一次缓存并标记 stale。
"""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

DEFAULT_CITY = "上海"
DEFAULT_LAT = 31.2304
DEFAULT_LON = 121.4737
TTL_SECONDS = 600

_lock = threading.Lock()
_cache: dict = {"data": None, "ts": 0.0}


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _config() -> tuple[str, float, float]:
    city = os.environ.get("SMART_HOME_WEATHER_CITY", DEFAULT_CITY)
    try:
        lat = float(os.environ.get("SMART_HOME_WEATHER_LAT", DEFAULT_LAT))
        lon = float(os.environ.get("SMART_HOME_WEATHER_LON", DEFAULT_LON))
    except ValueError:
        lat, lon = DEFAULT_LAT, DEFAULT_LON
    return city, lat, lon


def _request_open_meteo(lat: float, lon: float) -> tuple[float, float]:
    """从 Open-Meteo 获取当前温度（℃）与相对湿度（%）；测试可单独 monkeypatch。"""
    query = urllib.parse.urlencode({
        "latitude": lat, "longitude": lon,
        "current": "temperature_2m,relative_humidity_2m",
        "timezone": "Asia/Shanghai",
    })
    req = urllib.request.Request(
        f"https://api.open-meteo.com/v1/forecast?{query}",
        headers={"User-Agent": "smart-home-course-design/1.0"},
    )
    with urllib.request.urlopen(req, timeout=4) as resp:
        payload = json.load(resp)
    current = payload.get("current") or {}
    return float(current["temperature_2m"]), float(current["relative_humidity_2m"])


def get_outdoor(force: bool = False) -> dict:
    city, lat, lon = _config()
    now = time.time()
    with _lock:
        cached = _cache["data"]
        if not force and cached is not None and now - _cache["ts"] < TTL_SECONDS:
            return {**cached, "stale": False}
    if os.environ.get("SMART_HOME_WEATHER_OFFLINE", "").lower() in ("1", "true", "on"):
        with _lock:
            cached = _cache["data"]
        if cached is not None:
            return {**cached, "stale": True, "error": "offline"}
        return {"available": False, "city": city, "temperature": None, "humidity": None,
                "source": "Open-Meteo", "fetchedAt": None, "stale": True,
                "error": "offline"}
    try:
        temperature, humidity = _request_open_meteo(lat, lon)
        data = {
            "available": True, "city": city, "latitude": lat, "longitude": lon,
            "temperature": round(temperature, 1), "humidity": round(humidity),
            "source": "Open-Meteo", "fetchedAt": _now_iso(), "stale": False,
            "error": None,
        }
        with _lock:
            _cache["data"] = data
            _cache["ts"] = time.time()
        return data
    except Exception as exc:  # 网络/解析失败时保留可用缓存
        with _lock:
            cached = _cache["data"]
        if cached is not None:
            return {**cached, "stale": True, "error": f"{type(exc).__name__}: {exc}"}
        return {"available": False, "city": city, "latitude": lat, "longitude": lon,
                "temperature": None, "humidity": None, "source": "Open-Meteo",
                "fetchedAt": None, "stale": True,
                "error": f"{type(exc).__name__}: {exc}"}


def clear_cache() -> None:
    with _lock:
        _cache["data"] = None
        _cache["ts"] = 0.0
