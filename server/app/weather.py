# -*- coding: utf-8 -*-
"""室外天气：通过 Open-Meteo 免费接口获取真实室外温度与湿度（无 API Key）。

数据许可与署名：Open-Meteo（CC BY 4.0，https://open-meteo.com/）。
位置可由管理员“运行配置 → 天气位置”保存（优先），也可用环境变量覆盖默认值；
网络不可用时回退到同位置最近一次缓存并标记 stale。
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
# key = city|lat|lon -> (timestamp, data)
_cache: dict[str, tuple[float, dict]] = {}
# key = lat,lon -> 城市/地区名称
_geo_cache: dict[str, str] = {}


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _env_config() -> tuple[str, float, float]:
    city = os.environ.get("SMART_HOME_WEATHER_CITY", DEFAULT_CITY)
    try:
        lat = float(os.environ.get("SMART_HOME_WEATHER_LAT", DEFAULT_LAT))
        lon = float(os.environ.get("SMART_HOME_WEATHER_LON", DEFAULT_LON))
    except ValueError:
        lat, lon = DEFAULT_LAT, DEFAULT_LON
    return city, lat, lon


def _config(settings: dict | None = None) -> tuple[str, float, float]:
    env_city, env_lat, env_lon = _env_config()
    if not settings:
        return env_city, env_lat, env_lon
    try:
        city = str(settings.get("city") or env_city).strip() or env_city
        lat = float(settings.get("latitude", env_lat))
        lon = float(settings.get("longitude", env_lon))
    except (TypeError, ValueError):
        city, lat, lon = env_city, env_lat, env_lon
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


def _request_reverse_geocode(lat: float, lon: float) -> str | None:
    """按经纬度反查城市/地区名称（BigDataCloud 免费接口，无需 Key）；测试可单独 monkeypatch。"""
    query = urllib.parse.urlencode({
        "latitude": f"{lat:.4f}", "longitude": f"{lon:.4f}",
        "localityLanguage": "zh",
    })
    req = urllib.request.Request(
        f"https://api.bigdatacloud.net/data/reverse-geocode-client?{query}",
        headers={"User-Agent": "smart-home-course-design/1.0"},
    )
    with urllib.request.urlopen(req, timeout=3) as resp:
        payload = json.load(resp)
    for key in ("city", "locality", "principalSubdivision"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:40]
    return None


def reverse_city(lat: float, lon: float) -> str | None:
    key = f"{lat:.3f},{lon:.3f}"
    with _lock:
        cached = _geo_cache.get(key)
    if cached:
        return cached
    try:
        name = _request_reverse_geocode(lat, lon)
    except Exception:
        return None
    if name:
        with _lock:
            _geo_cache[key] = name
    return name


def get_outdoor(force: bool = False, settings: dict | None = None) -> dict:
    city, lat, lon = _config(settings)
    key = f"{city}|{lat:.4f}|{lon:.4f}"
    now = time.time()
    with _lock:
        entry = _cache.get(key)
        if not force and entry is not None and now - entry[0] < TTL_SECONDS:
            return {**entry[1], "stale": False}
    if os.environ.get("SMART_HOME_WEATHER_OFFLINE", "").lower() in ("1", "true", "on"):
        with _lock:
            entry = _cache.get(key)
        if entry is not None:
            return {**entry[1], "stale": True, "error": "offline"}
        return {"available": False, "city": city, "latitude": lat, "longitude": lon,
                "temperature": None, "humidity": None,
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
            _cache[key] = (time.time(), data)
        return data
    except Exception as exc:  # 网络/解析失败时保留同位置缓存
        with _lock:
            entry = _cache.get(key)
        if entry is not None:
            return {**entry[1], "stale": True, "error": f"{type(exc).__name__}: {exc}"}
        return {"available": False, "city": city, "latitude": lat, "longitude": lon,
                "temperature": None, "humidity": None, "source": "Open-Meteo",
                "fetchedAt": None, "stale": True,
                "error": f"{type(exc).__name__}: {exc}"}


def clear_cache() -> None:
    with _lock:
        _cache.clear()
        _geo_cache.clear()
