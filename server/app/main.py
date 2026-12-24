# -*- coding: utf-8 -*-
"""API 入口：REST + WebSocket，装配五层依赖。"""
from __future__ import annotations

import asyncio
import json
import os
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .climate import ClimateLoop
from .config import load_config, scene_condition, update_config
from .control import ControlService
from .drivers import DriverRegistry
from .errors import DomainError
from .inventory import InventoryService
from .repository import Repository
from .strategy import (ClimatePolicy, SceneContext, build_strategy,
                       check_conditions)
from . import auth, transfer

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
climate_loop = ClimateLoop(repo, control)


@asynccontextmanager
async def lifespan(_: FastAPI):
    task: asyncio.Task | None = None
    if os.environ.get("SMART_HOME_SAMPLER", "on").lower() not in ("off", "0", "false"):
        async def sampler() -> None:
            while True:
                try:
                    cfg = load_config(repo)
                    await climate_loop.tick()
                    seconds = int((cfg.get("climate") or {}).get("sampleSeconds", 30))
                    await asyncio.sleep(max(5, seconds))
                except asyncio.CancelledError:
                    raise
                except Exception:
                    await asyncio.sleep(30)

        task = asyncio.create_task(sampler())
    try:
        yield
    finally:
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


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


class RoomCarveIn(BaseModel):
    name: str
    polygon: list[list[float]]


class DeviceIn(BaseModel):
    roomId: str
    type: str
    name: str | None = None
    id: str | None = None


class DevicePatch(BaseModel):
    name: str | None = None
    roomId: str | None = None
    x: float | None = None
    y: float | None = None
    rotation: float | None = None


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


class LoginIn(BaseModel):
    username: str = auth.DEFAULT_USERNAME
    password: str


class CsvImportIn(BaseModel):
    kind: str
    content: str


class ConfigIn(BaseModel):
    climate: dict | None = None
    sceneConditions: dict | None = None
    customScenes: dict | None = None
    logs: dict | None = None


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


app = FastAPI(title="SmartHome API", version="1.2", lifespan=lifespan)
PUBLIC_WRITE_PATHS = {"/api/auth/login"}


@app.middleware("http")
async def auth_guard(request: Request, call_next):
    if (auth.auth_required()
            and request.method not in ("GET", "HEAD", "OPTIONS")
            and request.url.path not in PUBLIC_WRITE_PATHS
            and not auth.is_authorized(request.headers.get("authorization"))):
        return JSONResponse(status_code=401, content={
            "detail": {"error": "UNAUTHORIZED", "message": "请先登录后再执行写操作"}})
    return await call_next(request)


# CORS 最后加入，保证 401 响应也带跨域头，前端能读到错误。
app.add_middleware(CORSMiddleware, allow_origins=_cors_origins(),
                   allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(DomainError)
def domain_error_handler(_: Request, exc: DomainError) -> JSONResponse:
    detail = {"error": exc.code, "message": exc.message}
    if exc.details:
        detail["details"] = exc.details
    return JSONResponse(status_code=exc.status, content={"detail": detail})


@app.get("/api/health")
def health():
    return {"ok": True, "devices": len(repo.list_devices()), "rooms": len(repo.list_rooms())}


@app.get("/api/auth/status")
def auth_status():
    return {"required": auth.auth_required(), "configured": repo.user_count() > 0}


@app.post("/api/auth/login")
def auth_login(body: LoginIn):
    if not auth.auth_required():
        return {"required": False, "token": None, "expiresAt": None}
    if repo.user_count() == 0:
        raise DomainError("AUTH_NOT_CONFIGURED", "服务端尚未创建登录账号", 503)
    user = repo.get_user(body.username.strip())
    if not user or not auth.verify_password_hash(user["password_hash"], body.password):
        raise DomainError("AUTH_FAILED", "账号或密码错误", 401)
    token, expires_at = auth.create_token(sub=user["username"])
    return {"required": True, "token": token, "expiresAt": expires_at}


# ---------- 房间与墙体 ----------
@app.get("/api/rooms")
def rooms():
    return repo.list_rooms()


@app.post("/api/rooms", status_code=201)
async def room_add(body: RoomIn):
    room = inventory.create_room(body.model_dump())
    await broadcast({"type": "room.created", "data": room})
    return room


@app.post("/api/rooms/{room_id}/carve", status_code=201)
async def room_carve(room_id: str, body: RoomCarveIn):
    result = inventory.carve_room(room_id, body.model_dump())
    await broadcast({"type": "room.carved", "data": result})
    return result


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
def devices(room_id: str | None = None, type: str | None = None, q: str | None = None):
    return repo.list_devices(room_id, type, q)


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
    cfg = load_config(repo)
    items = repo.list_scenes()
    for sid, item in (cfg.get("customScenes") or {}).items():
        items.append({"id": sid, "name": item.get("name", sid),
                      "enabled": bool(item.get("enabled", True)), "custom": True})
    return items


def _presence_now() -> str:
    states = [d["state"].get("presence") for d in repo.list_devices() if d["type"] == "presence"]
    return "anyone" if any(bool(value) for value in states) else "nobody"


@app.post("/api/scenes/{scene_id}/trigger")
async def trigger(scene_id: str, room_id: str | None = None,
                  presence: str | None = None, season: str | None = None,
                  at: str | None = None):
    cfg = load_config(repo)
    scene = repo.get_scene(scene_id)
    custom = (cfg.get("customScenes") or {}).get(scene_id)
    strategy = build_strategy(repo, scene_id, cfg)
    if strategy is None or (scene is None and custom is None):
        raise HTTPException(404, "SCENE_NOT_FOUND")
    if scene is not None and not scene["enabled"]:
        raise DomainError("SCENE_DISABLED", f"场景「{scene['name']}」已停用", 409)
    if custom is not None and not custom.get("enabled", True):
        raise DomainError("SCENE_DISABLED", f"场景「{custom.get('name', scene_id)}」已停用", 409)
    if room_id is not None and repo.get_room(room_id) is None:
        raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
    if presence is not None and presence not in ("anyone", "nobody"):
        raise DomainError("INVALID_PRESENCE", "presence 只能取 anyone/nobody", 400)
    if season is not None and season not in ("summer", "winter", "mild"):
        raise DomainError("INVALID_SEASON", "season 只能取 summer/winter/mild", 400)
    try:
        now = datetime.fromisoformat(at) if at else datetime.now()
    except ValueError as exc:
        raise DomainError("INVALID_TIME", f"at 不是合法的 ISO 时间：{at}", 400) from exc
    env = repo.latest_env(room_id)
    if env is None:
        if room_id is not None:
            raise DomainError("NO_ENV_SAMPLE", "该房间暂无环境采样", 404)
        env = {"roomId": None, "temperature": 26.0, "humidity": 55.0}
    # 当前没有真实室外数据源：缺失时按室内值估算，并在响应中明确标记。
    outdoor = env.get("outdoor")
    outdoor_estimated = outdoor is None
    outdoor_value = float(env["temperature"] if outdoor_estimated else outdoor)
    ctx = SceneContext(
        season=season or ClimatePolicy.season_of(now.month),
        indoor=float(env["temperature"]), outdoor=outdoor_value,
        humidity=float(env["humidity"]),
        presence=presence or _presence_now(), now=now,
    )
    condition = scene_condition(cfg, scene_id)
    allowed, gate_reason = check_conditions(condition, ctx)
    plans = strategy.evaluate(ctx)
    climate_decision = strategy.climate_decision(ctx)
    reason = gate_reason if not allowed else (
        climate_decision.reason if climate_decision else "场景条件满足，执行动作集")
    decision = {
        "allowed": allowed, "reason": reason, "condition": condition,
        "season": ctx.season, "indoor": ctx.indoor, "outdoor": ctx.outdoor,
        "outdoorEstimated": outdoor_estimated, "humidity": ctx.humidity,
        "presence": ctx.presence,
        "targetTemp": climate_decision.target if climate_decision else None,
        "hysteresis": climate_decision.hysteresis if climate_decision else None,
    }
    context = {"roomId": env.get("roomId"), "indoor": ctx.indoor, "outdoor": ctx.outdoor,
               "outdoorEstimated": outdoor_estimated, "season": ctx.season}
    if not allowed:
        skipped = [{"deviceId": p["deviceId"], "capability": p["capability"],
                    "reason": gate_reason} for p in plans]
        return {"sceneId": scene_id, "total": 0, "planned": len(plans), "failed": 0,
                "results": [], "skipped": skipped, "decision": decision, "context": context}
    results = await control.dispatch(plans, scene_id=scene_id)
    failed = sum(1 for r in results if not r["ok"])
    return {"sceneId": scene_id, "total": len(results), "planned": len(plans),
            "failed": failed, "results": results, "skipped": [],
            "decision": decision, "context": context}


# ---------- 运行配置与温控闭环 ----------
@app.get("/api/config")
def config_get():
    return {"config": load_config(repo)}


@app.put("/api/config")
async def config_put(body: ConfigIn):
    patch = body.model_dump(exclude_none=True)
    cfg, changed = update_config(repo, patch, actor="owner")
    if "logs" in changed:
        logs = cfg.get("logs") or {}
        repo.prune_logs(int(logs.get("retentionDays", 7)), int(logs.get("maxRows", 100000)))
    await broadcast({"type": "config.changed", "data": {"changed": changed, "config": cfg}})
    return {"changed": changed, "config": cfg}


@app.get("/api/config/audit")
def config_audit(limit: int = 20):
    return repo.config_audit(min(max(limit, 1), 200))


@app.get("/api/climate/decisions")
def climate_decisions(device_id: str | None = None, limit: int = 50):
    return repo.climate_decisions(device_id, min(max(limit, 1), 500))


@app.post("/api/climate/tick")
async def climate_tick(season: str | None = None):
    if season is not None and season not in ("summer", "winter", "mild"):
        raise DomainError("INVALID_SEASON", "season 只能取 summer/winter/mild", 400)
    decisions = await climate_loop.tick(season=season)
    return {"season": season or ClimatePolicy.season_of(), "decisions": decisions}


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
def furniture(room_id: str | None = None, type_id: str | None = None,
              q: str | None = None):
    return repo.list_furniture(room_id, type_id, q)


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


# ---------- 导入导出 ----------
def _refresh_drivers() -> None:
    for device in repo.list_devices():
        drivers.unregister(device["id"])
        drivers.register(device)


@app.get("/api/export")
def export_all():
    return repo.export_snapshot()


@app.get("/api/export/{kind}.csv")
def export_csv(kind: str):
    content = transfer.export_csv(repo, kind)
    return Response(content=content, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{kind}.csv"'})


@app.post("/api/import")
async def import_json(payload: dict = Body(...)):
    counts = transfer.import_payload(repo, payload)
    _refresh_drivers()
    await broadcast({"type": "data.imported", "data": counts})
    return {"ok": True, **counts}


@app.post("/api/import/csv")
async def import_csv(body: CsvImportIn):
    payload = transfer.parse_csv(body.kind, body.content)
    counts = transfer.import_payload(repo, payload, include_state=False)
    if body.kind == "devices":
        _refresh_drivers()
    await broadcast({"type": "data.imported", "data": counts})
    return {"ok": True, **counts}


@app.websocket("/ws/state")
async def ws_state(ws: WebSocket):
    if auth.auth_required():
        token = ws.query_params.get("token", "")
        if not auth.is_authorized(f"Bearer {token}"):
            await ws.accept()
            await ws.close(code=1008)
            return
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
