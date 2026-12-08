# -*- coding: utf-8 -*-
"""API 入口：REST + WebSocket，装配五层依赖。"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .control import ControlService
from .drivers import DriverRegistry
from .errors import DomainError
from .inventory import InventoryService
from .repository import Repository
from .strategy import STRATEGIES, ClimatePolicy, SceneContext

DB_PATH = os.environ.get(
    "SMART_HOME_DB",
    str(Path(__file__).resolve().parent.parent / "data" / "smart_home.db"),
)

repo = Repository(DB_PATH)
drivers = DriverRegistry(repo)
inventory = InventoryService(repo, drivers)
_clients: set[WebSocket] = set()
_clients_lock = asyncio.Lock()


async def broadcast(payload: dict) -> None:
    text = json.dumps(payload, ensure_ascii=False)
    async with _clients_lock:
        dead = []
        for ws in _clients:
            try:
                await ws.send_text(text)
            except Exception:
                dead.append(ws)
        for ws in dead:
            _clients.discard(ws)


control = ControlService(repo, drivers, broadcast=broadcast)


class CommandIn(BaseModel):
    capability: str
    value: Any
    requestId: str | None = None


class EnvIn(BaseModel):
    roomId: str = "R2"
    temperature: float = Field(ge=-10, le=45)
    humidity: float = Field(ge=0, le=100)


class RoomIn(BaseModel):
    name: str
    polygon: list[list[float]]
    walls: list[list[float]] | None = None
    sort: int | None = None


class RoomPatch(BaseModel):
    name: str | None = None
    polygon: list[list[float]] | None = None
    walls: list[list[float]] | None = None
    sort: int | None = None


class DeviceIn(BaseModel):
    roomId: str
    type: str
    name: str | None = None
    id: str | None = None


class DevicePatch(BaseModel):
    name: str | None = None
    roomId: str | None = None


class FurnitureTypeIn(BaseModel):
    name: str
    w: int
    h: int
    id: str | None = None


class FurnitureTypePatch(BaseModel):
    name: str | None = None
    w: int | None = None
    h: int | None = None


class FurnitureIn(BaseModel):
    roomId: str
    typeId: str
    name: str | None = None
    x: float | None = None
    y: float | None = None
    rotation: int = 0
    deviceId: str | None = None


class FurniturePatch(BaseModel):
    roomId: str | None = None
    name: str | None = None
    x: float | None = None
    y: float | None = None
    rotation: int | None = None
    deviceId: str | None = None


STATUS = {"DEVICE_NOT_FOUND": 404, "CAPABILITY_UNSUPPORTED": 400,
          "VALUE_OUT_OF_RANGE": 400, "DEVICE_TIMEOUT": 504, "VERSION_CONFLICT": 409,
          "DRIVER_ERROR": 500, "SCENE_DISABLED": 409}


def _cors_origins() -> list[str]:
    raw = os.environ.get("SMART_HOME_CORS", "")
    if raw.strip():
        return [item.strip() for item in raw.split(",") if item.strip()]
    return [f"http://{host}:{port}"
            for host in ("localhost", "127.0.0.1")
            for port in (5173, 5174)]


app = FastAPI(title="SmartHome API", version="1.1")
app.add_middleware(CORSMiddleware, allow_origins=_cors_origins(),
                   allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(DomainError)
def domain_error_handler(_: Request, exc: DomainError) -> JSONResponse:
    return JSONResponse(status_code=exc.status,
                        content={"detail": {"error": exc.code, "message": exc.message}})


@app.get("/api/health")
def health():
    return {"ok": True, "devices": len(repo.list_devices()), "rooms": len(repo.list_rooms())}


# ---------- 房间与墙体 ----------
@app.get("/api/rooms")
def rooms():
    return repo.list_rooms()


@app.post("/api/rooms", status_code=201)
async def room_add(body: RoomIn):
    room = inventory.create_room(body.model_dump())
    await broadcast({"type": "room.created", "data": room})
    return room


@app.patch("/api/rooms/{room_id}")
async def room_patch(room_id: str, body: RoomPatch):
    room = inventory.update_room(room_id, body.model_dump(exclude_unset=True))
    await broadcast({"type": "room.updated", "data": room})
    return room


@app.delete("/api/rooms/{room_id}")
async def room_delete(room_id: str):
    result = inventory.delete_room(room_id)
    await broadcast({"type": "room.deleted", "data": result})
    return {"ok": True, **result}


# ---------- 设备实例 ----------
@app.get("/api/device-types")
def device_types():
    return inventory.device_types()


@app.get("/api/devices")
def devices(room_id: str | None = None):
    return repo.list_devices(room_id)


@app.post("/api/devices", status_code=201)
async def device_add(body: DeviceIn):
    device = inventory.create_device(body.model_dump())
    await broadcast({"type": "device.created", "data": device})
    return device


@app.get("/api/devices/{device_id}")
def device(device_id: str):
    d = repo.get_device(device_id)
    if not d:
        raise HTTPException(404, "DEVICE_NOT_FOUND")
    return d


@app.patch("/api/devices/{device_id}")
async def device_patch(device_id: str, body: DevicePatch):
    d = inventory.update_device(device_id, body.model_dump(exclude_unset=True))
    await broadcast({"type": "device.updated", "data": d})
    return d


@app.delete("/api/devices/{device_id}")
async def device_delete(device_id: str):
    result = inventory.delete_device(device_id)
    await broadcast({"type": "device.deleted", "data": result})
    return {"ok": True, **result}


@app.post("/api/devices/{device_id}/commands")
async def send_command(device_id: str, body: CommandIn):
    result = await control.send({"deviceId": device_id, "capability": body.capability,
                                 "value": body.value, "requestId": body.requestId})
    if not result["ok"]:
        code = str(result["error"]).split(":")[0]
        raise HTTPException(STATUS.get(code, 400), detail=result)
    return result


@app.post("/api/devices/{device_id}/reconnect")
async def reconnect_device(device_id: str):
    result = await control.reconnect(device_id)
    if not result["ok"]:
        code = str(result["error"]).split(":")[0]
        raise HTTPException(STATUS.get(code, 400), detail=result)
    return result


@app.get("/api/devices/{device_id}/state-logs")
def state_logs(device_id: str, limit: int = 50):
    return repo.state_logs(device_id, min(max(limit, 1), 500))


# ---------- 环境与场景 ----------
@app.get("/api/env/latest")
def env_latest(room_id: str | None = None):
    env = repo.latest_env(room_id)
    if not env:
        raise HTTPException(404, "NO_ENV_SAMPLE")
    return env


@app.get("/api/env/history")
def env_history(room_id: str | None = None, limit: int = 60):
    return repo.env_history(room_id, min(max(limit, 2), 500))


@app.post("/api/env")
def env_add(body: EnvIn):
    if repo.get_room(body.roomId) is None:
        raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
    repo.add_env(body.roomId, body.temperature, body.humidity)
    return repo.latest_env(body.roomId)


@app.get("/api/scenes")
def scenes():
    return repo.list_scenes()


@app.post("/api/scenes/{scene_id}/trigger")
async def trigger(scene_id: str, room_id: str | None = None):
    cls = STRATEGIES.get(scene_id)
    scene = repo.get_scene(scene_id)
    if cls is None or scene is None:
        raise HTTPException(404, "SCENE_NOT_FOUND")
    if not scene["enabled"]:
        raise DomainError("SCENE_DISABLED", f"场景「{scene['name']}」已停用", 409)
    if room_id is not None and repo.get_room(room_id) is None:
        raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
    env = repo.latest_env(room_id)
    if env is None:
        if room_id is not None:
            raise DomainError("NO_ENV_SAMPLE", "该房间暂无环境采样", 404)
        env = {"roomId": None, "temperature": 26.0, "humidity": 55.0}
    # 当前没有真实室外数据源：缺失时按室内值估算，并在响应中明确标记。
    outdoor = env.get("outdoor")
    outdoor_estimated = outdoor is None
    outdoor_value = float(env["temperature"] if outdoor_estimated else outdoor)
    ctx = SceneContext(season=ClimatePolicy.season_of(), indoor=float(env["temperature"]),
                       outdoor=outdoor_value, humidity=float(env["humidity"]))
    plans = cls(repo).evaluate(ctx)
    results = await control.dispatch(plans, scene_id=scene_id)
    failed = sum(1 for r in results if not r["ok"])
    return {"sceneId": scene_id, "total": len(results), "failed": failed, "results": results,
            "context": {"roomId": env.get("roomId"), "indoor": float(env["temperature"]),
                        "outdoor": outdoor_value, "outdoorEstimated": outdoor_estimated,
                        "season": ctx.season}}


# ---------- 家具类型 ----------
@app.get("/api/furniture-types")
def furniture_types():
    return repo.furniture_types()


@app.post("/api/furniture-types", status_code=201)
async def furniture_type_add(body: FurnitureTypeIn):
    item = inventory.create_furniture_type(body.model_dump())
    await broadcast({"type": "furnitureType.created", "data": item})
    return item


@app.patch("/api/furniture-types/{type_id}")
async def furniture_type_patch(type_id: str, body: FurnitureTypePatch):
    item = inventory.update_furniture_type(type_id, body.model_dump(exclude_unset=True))
    await broadcast({"type": "furnitureType.updated", "data": item})
    return item


@app.delete("/api/furniture-types/{type_id}")
async def furniture_type_delete(type_id: str):
    result = inventory.delete_furniture_type(type_id)
    await broadcast({"type": "furnitureType.deleted", "data": result})
    return {"ok": True, **result}


# ---------- 家具实例 ----------
@app.get("/api/furniture")
def furniture(room_id: str | None = None):
    return repo.list_furniture(room_id)


@app.post("/api/furniture", status_code=201)
async def furniture_add(body: FurnitureIn):
    item = inventory.create_furniture(body.model_dump())
    await broadcast({"type": "furniture.created", "data": item})
    return item


@app.patch("/api/furniture/{fid}")
async def furniture_patch(fid: str, body: FurniturePatch):
    item = inventory.update_furniture(fid, body.model_dump(exclude_unset=True))
    await broadcast({"type": "furniture.updated", "data": item})
    return item


@app.delete("/api/furniture/{fid}")
async def furniture_delete(fid: str):
    result = inventory.delete_furniture(fid)
    await broadcast({"type": "furniture.deleted", "data": result})
    return {"ok": True, **result}


@app.websocket("/ws/state")
async def ws_state(ws: WebSocket):
    await ws.accept()
    async with _clients_lock:
        _clients.add(ws)
    try:
        await ws.send_text(json.dumps({"type": "hello", "data": {"devices": len(drivers.all())}},
                                      ensure_ascii=False))
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        async with _clients_lock:
            _clients.discard(ws)


_dist = Path(__file__).resolve().parent.parent.parent / "web" / "dist"
if _dist.exists():
    app.mount("/", StaticFiles(directory=str(_dist), html=True), name="web")
