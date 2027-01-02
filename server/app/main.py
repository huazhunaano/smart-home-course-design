# -*- coding: utf-8 -*-
"""API 入口：REST + WebSocket，装配五层依赖。"""
from __future__ import annotations

import asyncio
import json
import os
import time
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
from .config import load_config, scene_condition, update_config, validate_patch
from .control import ControlService
from .drivers import DriverRegistry
from .errors import DomainError
from .inventory import InventoryService
from .repository import Repository
from .strategy import (ClimatePolicy, SceneContext, build_strategy,
                       check_conditions)
from . import auth, nlp, transfer, weather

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
climate_loop = ClimateLoop(repo, control, weather_provider=weather.get_outdoor)


def _auth_user(request: Request) -> dict | None:
    if not auth.auth_required():
        return {"username": "system", "display_name": "本机模式", "role": "admin"}
    username = getattr(request.state, "username", None)
    if not username:
        return None
    return repo.get_user(username)


def _actor(request: Request) -> tuple[str, str]:
    user = _auth_user(request)
    if user:
        return user["username"], user.get("role") or "user"
    return "anonymous", "user"


def require_admin(request: Request) -> dict | None:
    if not auth.auth_required():
        return _auth_user(request)
    user = _auth_user(request)
    if not user or (user.get("role") or "user") != "admin":
        raise DomainError("FORBIDDEN", "需要管理员权限", 403)
    return user


def require_admin_or_member(request: Request) -> dict | None:
    if not auth.auth_required():
        return _auth_user(request)
    user = _auth_user(request)
    if not user:
        raise DomainError("UNAUTHORIZED", "请先登录", 401)
    return user


def _audit(request: Request, action: str, target_type: str, *, target_id: str | None = None,
           target_name: str | None = None, room_id: str | None = None,
           detail: Any = None, result: str = "ok") -> None:
    actor, role = _actor(request)
    repo.add_audit({
        "actor": actor, "actorRole": role, "action": action, "targetType": target_type,
        "targetId": target_id, "targetName": target_name, "roomId": room_id,
        "detail": detail, "result": result,
    })


@asynccontextmanager
async def lifespan(_: FastAPI):
    task: asyncio.Task | None = None
    if os.environ.get("SMART_HOME_SAMPLER", "on").lower() not in ("off", "0", "false"):
        async def sampler() -> None:
            while True:
                try:
                    cfg = load_config(repo)
                    # 先把在线温湿度传感器的当前读数补记为采样，再执行自动化判定。
                    climate_loop.sample_sensors()
                    await climate_loop.tick()
                    seconds = int((cfg.get("climate") or {}).get("sampleSeconds", 30))
                    await asyncio.sleep(max(5, seconds))
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    try:
                        repo.add_maintenance_log(
                            "sampler.error", {"error": f"{type(exc).__name__}: {exc}"[:500]})
                    except Exception:
                        pass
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


class DemoSwitchIn(BaseModel):
    mode: str


class NlIn(BaseModel):
    text: str
    confirmed: bool = False


class EnvIn(BaseModel):
    roomId: str = "R2"
    temperature: float = Field(ge=-20, le=60)
    humidity: float = Field(ge=0, le=100)


class RoomIn(BaseModel):
    name: str
    polygon: list[list[float]]
    walls: list[list[float]] | None = None
    sort: int | None = None
    floorId: str | None = None


class RoomPatch(BaseModel):
    name: str | None = None
    polygon: list[list[float]] | None = None
    walls: list[list[float]] | None = None
    sort: int | None = None
    floorId: str | None = None


class FloorIn(BaseModel):
    id: str | None = None
    name: str
    sort: int | None = None
    elevation: float | None = 0


class FloorPatch(BaseModel):
    name: str | None = None
    sort: int | None = None
    elevation: float | None = None


class OpeningIn(BaseModel):
    id: str | None = None
    roomId: str
    kind: str
    x1: float
    y1: float
    x2: float
    y2: float
    swing: int = 1


class OpeningPatch(BaseModel):
    roomId: str | None = None
    kind: str | None = None
    x1: float | None = None
    y1: float | None = None
    x2: float | None = None
    y2: float | None = None
    swing: int | None = None


class CustomSceneIn(BaseModel):
    name: str
    actions: list[dict]
    conditions: dict | None = None
    enabled: bool = True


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
    # 3D 沙盘自由拖拽：true 时跳过按房间边界的落点校验
    free: bool = False
    # 恢复自动落位：清空手动坐标（撤销“拖动设备”时使用）
    auto: bool = False


class FurnitureTypeIn(BaseModel):
    name: str
    w: int
    h: int
    id: str | None = None
    icon: str | None = None


class FurnitureTypePatch(BaseModel):
    name: str | None = None
    w: int | None = None
    h: int | None = None
    icon: str | None = None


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


class PasswordChangeIn(BaseModel):
    oldPassword: str
    newPassword: str


class CsvImportIn(BaseModel):
    kind: str
    content: str


class ConfigIn(BaseModel):
    climate: dict | None = None
    sceneConditions: dict | None = None
    weather: dict | None = None
    automation: dict | None = None
    customScenes: dict | None = None
    logs: dict | None = None


class FurniturePatch(BaseModel):
    roomId: str | None = None
    name: str | None = None
    x: float | None = None
    y: float | None = None
    rotation: int | None = None
    deviceId: str | None = None
    free: bool = False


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


app = FastAPI(title="SmartHome API", version="1.3")
# 仅登录、鉴权状态与健康检查对外公开；其余接口（含只读 GET）都要求有效令牌。
PUBLIC_PATHS = {"/api/auth/login", "/api/auth/status", "/api/health"}


def _token_username(request: Request) -> str | None:
    """校验 Bearer 令牌并核对账号是否存在、令牌版本是否仍有效（改密后旧令牌失效）。"""
    token = request.headers.get("authorization", "").partition(" ")[2].strip()
    payload = auth.verify_token(token)
    if not payload:
        return None
    username = payload.get("sub")
    if not isinstance(username, str) or not username:
        return None
    user = repo.get_user(username)
    if user is None:
        return None
    if int(user.get("token_version") or 1) != int(payload.get("ver", 0)):
        return None
    return username


@app.middleware("http")
async def auth_guard(request: Request, call_next):
    if auth.auth_required():
        request.state.username = _token_username(request)
        path = request.url.path
        if (path.startswith("/api/") and path not in PUBLIC_PATHS
                and request.method != "OPTIONS" and request.state.username is None):
            return JSONResponse(status_code=401, content={
                "detail": {"error": "UNAUTHORIZED", "message": "请先登录后再访问"}})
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
def auth_login(request: Request, body: LoginIn):
    if not auth.auth_required():
        return {"required": False, "token": None, "expiresAt": None}
    if repo.user_count() == 0:
        raise DomainError("AUTH_NOT_CONFIGURED", "服务端尚未创建登录账号", 503)
    username = body.username.strip()
    host = request.client.host if request.client else "-"
    throttle_key = f"{host}|{username}"
    retry_after = auth.login_retry_after(throttle_key)
    if retry_after:
        raise DomainError("AUTH_LOCKED", f"登录失败次数过多，请 {retry_after} 秒后再试", 429)
    user = repo.get_user(username)
    if not user or not auth.verify_password_hash(user["password_hash"], body.password):
        auth.record_login_failure(throttle_key)
        raise DomainError("AUTH_FAILED", "账号或密码错误", 401)
    auth.clear_login_failures(throttle_key)
    token, expires_at = auth.create_token(sub=user["username"],
                                          ver=int(user.get("token_version") or 1))
    return {"required": True, "token": token, "expiresAt": expires_at,
            "username": user["username"], "displayName": user.get("display_name") or user["username"],
            "role": user.get("role") or "user"}


@app.get("/api/auth/me")
def auth_me(request: Request):
    user = _auth_user(request)
    if user is None:
        raise HTTPException(401, "UNAUTHORIZED")
    using_default = auth.verify_password_hash(user.get("password_hash"), auth.DEFAULT_PASSWORD)
    return {"username": user["username"], "displayName": user.get("display_name") or user["username"],
            "role": user.get("role") or "user", "authRequired": auth.auth_required(),
            "usingDefaultPassword": bool(using_default)}


@app.post("/api/auth/change-password")
def auth_change_password(request: Request, body: PasswordChangeIn):
    if not auth.auth_required():
        raise DomainError("AUTH_NOT_REQUIRED", "当前未启用登录鉴权，无需修改密码", 400)
    username = getattr(request.state, "username", None)
    if not username:
        raise DomainError("UNAUTHORIZED", "请先登录", 401)
    user = repo.get_user(username)
    if user is None:
        raise DomainError("USER_NOT_FOUND", "账号不存在", 404)
    if not auth.verify_password_hash(user["password_hash"], body.oldPassword):
        raise DomainError("AUTH_FAILED", "原密码不正确", 400)
    if body.newPassword == body.oldPassword:
        raise DomainError("WEAK_PASSWORD", "新密码不能与原密码相同", 400)
    problem = auth.validate_password(body.newPassword, username)
    if problem:
        raise DomainError("WEAK_PASSWORD", problem, 400)
    repo.update_password(username, auth.hash_password(body.newPassword))
    _audit(request, "auth.change_password", "user", target_id=username, target_name=username,
           detail={"username": username})
    return {"ok": True, "relogin": True}


# ---------- 房间与墙体 ----------
@app.get("/api/rooms")
def rooms(floor_id: str | None = None):
    return repo.list_rooms(floor_id)


@app.post("/api/rooms", status_code=201)
async def room_add(request: Request, body: RoomIn):
    require_admin(request)
    room = inventory.create_room(body.model_dump())
    await broadcast({"type": "room.created", "data": room})
    _audit(request, "room.create", "room", target_id=room["id"], target_name=room["name"],
           room_id=room["id"], detail={"name": room["name"], "floorId": room.get("floorId"),
                                       "polygon": room["polygon"]})
    return room


@app.post("/api/rooms/{room_id}/carve", status_code=201)
async def room_carve(request: Request, room_id: str, body: RoomCarveIn):
    require_admin(request)
    result = inventory.carve_room(room_id, body.model_dump())
    await broadcast({"type": "room.carved", "data": result})
    child = next((r for r in repo.list_rooms()
                  if r.get("parentId") == room_id and r["name"] == body.name), None)
    _audit(request, "room.carve", "room", target_id=child["id"] if child else room_id,
           target_name=body.name, room_id=room_id,
           detail={"parentId": room_id, "name": body.name, "polygon": body.polygon})
    return result


@app.patch("/api/rooms/{room_id}")
async def room_patch(request: Request, room_id: str, body: RoomPatch):
    require_admin(request)
    patch = body.model_dump(exclude_unset=True)
    room = inventory.update_room(room_id, patch)
    await broadcast({"type": "room.updated", "data": room})
    _audit(request, "room.update", "room", target_id=room_id, target_name=room["name"],
           room_id=room_id, detail={"patch": patch})
    return room


@app.delete("/api/rooms/{room_id}")
async def room_delete(request: Request, room_id: str):
    require_admin(request)
    room = repo.get_room(room_id)
    result = inventory.delete_room(room_id)
    await broadcast({"type": "room.deleted", "data": result})
    _audit(request, "room.delete", "room", target_id=room_id,
           target_name=room["name"] if room else room_id, room_id=room_id, detail=result)
    return {"ok": True, **result}


# ---------- 楼层与门窗 ----------
@app.get("/api/floors")
def floors():
    return repo.list_floors()


@app.post("/api/floors", status_code=201)
async def floor_add(request: Request, body: FloorIn):
    require_admin(request)
    item = inventory.create_floor(body.model_dump())
    await broadcast({"type": "floor.created", "data": item})
    _audit(request, "floor.create", "floor", target_id=item["id"], target_name=item["name"],
           detail=item)
    return item


@app.patch("/api/floors/{floor_id}")
async def floor_patch(request: Request, floor_id: str, body: FloorPatch):
    require_admin(request)
    item = inventory.update_floor(floor_id, body.model_dump(exclude_unset=True))
    await broadcast({"type": "floor.updated", "data": item})
    _audit(request, "floor.update", "floor", target_id=floor_id, target_name=item["name"],
           detail=item)
    return item


@app.delete("/api/floors/{floor_id}")
async def floor_delete(request: Request, floor_id: str):
    require_admin(request)
    item = repo.get_floor(floor_id)
    result = inventory.delete_floor(floor_id)
    await broadcast({"type": "floor.deleted", "data": result})
    _audit(request, "floor.delete", "floor", target_id=floor_id,
           target_name=item["name"] if item else floor_id, detail=result)
    return {"ok": True, **result}


@app.get("/api/openings")
def openings(room_id: str | None = None):
    return inventory.list_openings(room_id)


@app.post("/api/openings", status_code=201)
async def opening_add(request: Request, body: OpeningIn):
    require_admin(request)
    item = inventory.create_opening(body.model_dump())
    await broadcast({"type": "opening.created", "data": item})
    _audit(request, "opening.create", "opening", target_id=item["id"],
           target_name=f"{item['kind']} {item['roomId']}", room_id=item["roomId"], detail=item)
    return item


@app.patch("/api/openings/{opening_id}")
async def opening_patch(request: Request, opening_id: str, body: OpeningPatch):
    require_admin(request)
    item = inventory.update_opening(opening_id, body.model_dump(exclude_unset=True))
    await broadcast({"type": "opening.updated", "data": item})
    _audit(request, "opening.update", "opening", target_id=opening_id,
           target_name=f"{item['kind']} {item['roomId']}", room_id=item["roomId"], detail=item)
    return item


@app.delete("/api/openings/{opening_id}")
async def opening_delete(request: Request, opening_id: str):
    require_admin(request)
    item = repo.get_opening(opening_id)
    result = inventory.delete_opening(opening_id)
    await broadcast({"type": "opening.deleted", "data": result})
    _audit(request, "opening.delete", "opening", target_id=opening_id,
           target_name=f"{item['kind']} {item['roomId']}" if item else opening_id,
           room_id=item["roomId"] if item else None, detail=result)
    return {"ok": True, **result}


@app.post("/api/floorplans/realistic-template")
async def apply_realistic_template(request: Request):
    require_admin(request)
    result = inventory.apply_realistic_template()
    await broadcast({"type": "floorplan.template", "data": result})
    _audit(request, "template.apply", "floorplan", target_id="realistic",
           target_name="真实户型模板", detail=result)
    return {"ok": True, **result}


# ---------- 设备实例 ----------
@app.get("/api/device-types")
def device_types():
    return inventory.device_types()


@app.get("/api/devices")
def devices(room_id: str | None = None, type: str | None = None, q: str | None = None):
    return repo.list_devices(room_id, type, q)


@app.post("/api/devices", status_code=201)
async def device_add(request: Request, body: DeviceIn):
    require_admin(request)
    device = inventory.create_device(body.model_dump())
    await broadcast({"type": "device.created", "data": device})
    _audit(request, "device.create", "device", target_id=device["id"],
           target_name=device["name"], room_id=device["roomId"],
           detail={"roomId": device["roomId"], "type": device["type"], "name": device["name"]})
    return device


@app.get("/api/devices/{device_id}")
def device(device_id: str):
    d = repo.get_device(device_id)
    if not d:
        raise HTTPException(404, "DEVICE_NOT_FOUND")
    return d


@app.patch("/api/devices/{device_id}")
async def device_patch(request: Request, device_id: str, body: DevicePatch):
    require_admin(request)
    patch = body.model_dump(exclude_unset=True)
    d = inventory.update_device(device_id, patch)
    await broadcast({"type": "device.updated", "data": d})
    _audit(request, "device.update", "device", target_id=device_id, target_name=d["name"],
           room_id=d["roomId"], detail={"patch": patch})
    return d


@app.delete("/api/devices/{device_id}")
async def device_delete(request: Request, device_id: str):
    require_admin(request)
    device = repo.get_device(device_id)
    result = inventory.delete_device(device_id)
    await broadcast({"type": "device.deleted", "data": result})
    _audit(request, "device.delete", "device", target_id=device_id,
           target_name=device["name"] if device else device_id,
           room_id=device["roomId"] if device else None, detail=result)
    return {"ok": True, **result}


@app.post("/api/devices/{device_id}/commands")
async def send_command(request: Request, device_id: str, body: CommandIn):
    device = repo.get_device(device_id)
    result = await control.send({"deviceId": device_id, "capability": body.capability,
                                 "value": body.value, "requestId": body.requestId})
    state = result.get("state") if isinstance(result.get("state"), dict) else {}
    _audit(request, "device.command", "device", target_id=device_id,
           target_name=device["name"] if device else device_id,
           room_id=device["roomId"] if device else None,
           detail={"capability": body.capability, "value": body.value,
                   "ok": result.get("ok"), "error": result.get("error"),
                   "power": state.get("power"), "state": state},
           result="ok" if result.get("ok") else "error")
    if not result["ok"]:
        code = str(result["error"]).split(":")[0]
        raise HTTPException(STATUS.get(code, 400), detail=result)
    return result


@app.post("/api/devices/{device_id}/reconnect")
async def reconnect_device(request: Request, device_id: str):
    device = repo.get_device(device_id)
    result = await control.reconnect(device_id)
    _audit(request, "device.reconnect", "device", target_id=device_id,
           target_name=device["name"] if device else device_id,
           room_id=device["roomId"] if device else None,
           detail={"ok": result.get("ok"), "error": result.get("error")},
           result="ok" if result.get("ok") else "error")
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
async def trigger(request: Request, scene_id: str, room_id: str | None = None,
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
    # 优先使用 Open-Meteo 室外天气；不可用时按室内值估算并在响应中明确标记。
    outdoor_info = weather.get_outdoor(settings=cfg.get("weather"))
    outdoor = outdoor_info.get("temperature") if outdoor_info.get("available") else env.get("outdoor")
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
    scene_name = scene["name"] if scene is not None else (custom or {}).get("name", scene_id)
    device_map = {d["id"]: d for d in repo.list_devices()}

    def audit_items(items: list[dict]) -> list[dict]:
        out = []
        for r in items:
            d = device_map.get(r.get("deviceId"), {})
            state = r.get("state") if isinstance(r.get("state"), dict) else {}
            out.append({
                "deviceId": r.get("deviceId"), "deviceName": d.get("name"),
                "roomId": d.get("roomId"), "capability": r.get("capability"),
                "value": r.get("value"), "ok": r.get("ok"), "error": r.get("error"),
                "power": state.get("power"), "state": state,
            })
        return out

    if not allowed:
        skipped = [{"deviceId": p["deviceId"], "capability": p["capability"],
                    "reason": gate_reason} for p in plans]
        _audit(request, "scene.trigger", "scene", target_id=scene_id, target_name=scene_name,
               room_id=room_id, result="skipped",
               detail={"sceneId": scene_id, "roomId": room_id, "failed": 0,
                       "skipped": skipped, "reason": gate_reason})
        return {"sceneId": scene_id, "total": 0, "planned": len(plans), "failed": 0,
                "results": [], "skipped": skipped, "decision": decision, "context": context}
    results = await control.dispatch(plans, scene_id=scene_id)
    failed = sum(1 for r in results if not r["ok"])
    _audit(request, "scene.trigger", "scene", target_id=scene_id, target_name=scene_name,
           room_id=room_id, result="ok" if failed == 0 else "error",
           detail={"sceneId": scene_id, "roomId": room_id, "total": len(results),
                   "failed": failed, "devices": audit_items(results),
                   "skipped": [], "reason": reason})
    return {"sceneId": scene_id, "total": len(results), "planned": len(plans),
            "failed": failed, "results": results, "skipped": [],
            "decision": decision, "context": context}


# ---------- 运行配置与温控闭环 ----------
@app.get("/api/config")
def config_get():
    return {"config": load_config(repo)}


@app.put("/api/config")
async def config_put(request: Request, body: ConfigIn):
    require_admin(request)
    patch = body.model_dump(exclude_none=True)
    before = load_config(repo)
    actor, _role = _actor(request)
    cfg, changed = update_config(repo, patch, actor=actor)
    if "logs" in changed:
        logs = cfg.get("logs") or {}
        repo.prune_logs(int(logs.get("retentionDays", 7)), int(logs.get("maxRows", 100000)))
    await broadcast({"type": "config.changed", "data": {"changed": changed, "config": cfg}})
    _audit(request, "config.update", "config", target_id=",".join(changed) or "system",
           target_name="运行配置",
           detail={"changed": changed,
                   "before": {k: before.get(k) for k in changed},
                   "after": {k: cfg.get(k) for k in changed}})
    return {"changed": changed, "config": cfg}


@app.get("/api/config/audit")
def config_audit(request: Request, limit: int = 20):
    require_admin(request)
    return repo.config_audit(min(max(limit, 1), 200))


@app.get("/api/maintenance/logs")
def maintenance_logs(request: Request, limit: int = 20):
    require_admin(request)
    return repo.maintenance_logs(min(max(limit, 1), 200))


@app.get("/api/audit/logs")
def audit_logs(request: Request, limit: int = 100, offset: int = 0,
               action: str | None = None, actor: str | None = None,
               target_type: str | None = None, q: str | None = None,
               room_id: str | None = None):
    require_admin(request)
    return repo.list_audit(min(max(limit, 1), 500), max(offset, 0), action, actor,
                           target_type, q, room_id)


# ---------- 自定义场景 ----------
@app.get("/api/custom-scenes")
def custom_scenes():
    cfg = load_config(repo)
    return cfg.get("customScenes") or {}


@app.put("/api/custom-scenes/{scene_id}")
async def custom_scene_put(request: Request, scene_id: str, body: CustomSceneIn):
    require_admin_or_member(request)
    cfg = load_config(repo)
    scenes = dict(cfg.get("customScenes") or {})
    item = body.model_dump()
    item["conditions"] = item.get("conditions") or {"presence": "any"}
    scenes[scene_id] = item
    validate_patch({"customScenes": scenes})
    actor, _role = _actor(request)
    before = cfg.get("customScenes") or {}
    repo.set_config("customScenes", scenes, actor=actor)
    await broadcast({"type": "config.changed",
                     "data": {"changed": ["customScenes"], "config": {**cfg, "customScenes": scenes}}})
    _audit(request, "scene.update" if scene_id in before else "scene.create", "scene",
           target_id=scene_id, target_name=item.get("name") or scene_id,
           detail={"sceneId": scene_id, "name": item.get("name"),
                   "actions": item.get("actions"), "conditions": item.get("conditions"),
                   "enabled": item.get("enabled", True),
                   "before": before.get(scene_id)})
    return {"id": scene_id, **item}


@app.delete("/api/custom-scenes/{scene_id}")
async def custom_scene_delete(request: Request, scene_id: str):
    require_admin_or_member(request)
    cfg = load_config(repo)
    before = cfg.get("customScenes") or {}
    if scene_id not in before:
        raise DomainError("SCENE_NOT_FOUND", "自定义场景不存在", 404)
    scenes = {k: v for k, v in before.items() if k != scene_id}
    actor, _role = _actor(request)
    repo.set_config("customScenes", scenes, actor=actor)
    await broadcast({"type": "config.changed",
                     "data": {"changed": ["customScenes"], "config": {**cfg, "customScenes": scenes}}})
    _audit(request, "scene.delete", "scene", target_id=scene_id,
           target_name=before[scene_id].get("name", scene_id),
           detail={"sceneId": scene_id, "before": before[scene_id]})
    return {"ok": True, "sceneId": scene_id}


@app.get("/api/climate/decisions")
def climate_decisions(device_id: str | None = None, limit: int = 50):
    return repo.climate_decisions(device_id, min(max(limit, 1), 500))


@app.post("/api/climate/tick")
async def climate_tick(season: str | None = None):
    if season is not None and season not in ("summer", "winter", "mild"):
        raise DomainError("INVALID_SEASON", "season 只能取 summer/winter/mild", 400)
    decisions = await climate_loop.tick(season=season)
    return {"season": season or ClimatePolicy.season_of(), "decisions": decisions}


# ---------- 室外天气 / E1 自动化 / 演示数据 / E3 自然语言 ----------
@app.get("/api/weather/outdoor")
def weather_outdoor(force: bool = False, lat: float | None = None, lon: float | None = None,
                    city: str | None = None):
    if (lat is None) != (lon is None):
        raise DomainError("INVALID_LOCATION", "经纬度需要同时提供", 400)
    if lat is not None and lon is not None:
        if not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
            raise DomainError("INVALID_LOCATION", "经纬度超出范围", 400)
        name = (city or "").strip()[:40] or weather.reverse_city(lat, lon) or "当前位置"
        data = weather.get_outdoor(
            force=force,
            settings={"city": name, "latitude": lat, "longitude": lon},
        )
        return {**data, "located": True}
    cfg = load_config(repo)
    return weather.get_outdoor(force=force, settings=cfg.get("weather"))


@app.get("/api/automation/decisions")
def automation_decisions(room_id: str | None = None, limit: int = 50):
    return repo.automation_decisions(min(max(limit, 1), 500), room_id)


@app.post("/api/automation/tick")
async def automation_tick(request: Request, season: str | None = None):
    require_admin(request)
    if season is not None and season not in ("summer", "winter", "mild"):
        raise DomainError("INVALID_SEASON", "season 只能取 summer/winter/mild", 400)
    decisions = await climate_loop.tick(season=season)
    auto = repo.automation_decisions(50)
    _audit(request, "automation.tick", "automation", target_id="tick",
           target_name="环境自适应策略", detail={"climate": len(decisions), "automation": len(auto)})
    return {"season": season or ClimatePolicy.season_of(),
            "decisions": decisions, "automation": auto}


@app.post("/api/devices/{device_id}/sensor")
async def sensor_simulate(request: Request, device_id: str, payload: dict = Body(...)):
    require_admin(request)
    device = repo.get_device(device_id)
    if device is None:
        raise DomainError("DEVICE_NOT_FOUND", "设备不存在", 404)
    allowed = {
        "presence": {"presence": bool, "idleSec": int},
        "lux": {"lux": (int, float)},
        "thsensor": {"temperature": (int, float), "humidity": (int, float)},
    }.get(device["type"])
    if not allowed:
        raise DomainError("INVALID_SENSOR", "该设备不是可模拟的传感器", 400)
    patch: dict = {}
    for key, value in payload.items():
        if key not in allowed:
            raise DomainError("INVALID_SENSOR", f"不支持的传感器字段：{key}", 400)
        expected = allowed[key]
        if expected is bool:
            if not isinstance(value, bool):
                raise DomainError("INVALID_SENSOR", f"{key} 需要布尔值", 400)
            patch[key] = value
            if key == "presence":
                patch.setdefault("idleSec", 0 if value else patch.get("idleSec", 0))
        elif expected is int:
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise DomainError("INVALID_SENSOR", f"{key} 需要非负整数", 400)
            patch[key] = value
        else:
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise DomainError("INVALID_SENSOR", f"{key} 需要数字", 400)
            if key == "humidity" and not (0 <= value <= 100):
                raise DomainError("INVALID_SENSOR", "湿度需在 0–100", 400)
            if key == "temperature" and not (-20 <= value <= 60):
                raise DomainError("INVALID_SENSOR", "温度需在 -20–60", 400)
            if key == "lux" and not (0 <= value <= 100000):
                raise DomainError("INVALID_SENSOR", "光照需在 0–100000 lx", 400)
            patch[key] = float(value) if key == "temperature" else round(float(value), 1)
    if not patch:
        raise DomainError("INVALID_SENSOR", "至少提供一个传感器字段", 400)
    driver = drivers.get(device_id)
    if driver is None:
        raise DomainError("DRIVER_NOT_FOUND", "驱动不存在", 404)
    state = {**driver.set_state_values(patch), "online": True}
    persisted = repo.save_state(device_id, state, device["version"], "simulator:sensor")
    version, updated_at = persisted
    if (device["type"] == "thsensor"
            and isinstance(state.get("temperature"), (int, float))
            and isinstance(state.get("humidity"), (int, float))):
        # 模拟的温湿度同步写入环境采样，供环境趋势与 E1 自动策略即时使用。
        repo.add_env(device["roomId"], round(float(state["temperature"]), 1),
                     round(float(state["humidity"]), 1))
    await broadcast({"type": "device.state", "data": {
        "deviceId": device_id, "state": state, "version": version,
        "updatedAt": updated_at, "ts": time.time()}})
    _audit(request, "sensor.simulate", "device", target_id=device_id,
           target_name=device["name"], room_id=device["roomId"], detail={"patch": patch})
    return {**device, "state": state, "version": version, "updatedAt": updated_at}


@app.post("/api/demo/switch")
async def demo_switch(request: Request, body: DemoSwitchIn):
    require_admin(request)
    if body.mode not in ("full", "blank"):
        raise DomainError("INVALID_DEMO_MODE", "mode 只能取 full 或 blank", 400)
    counts = repo.reset_demo(body.mode)
    _refresh_drivers()
    await broadcast({"type": "demo.switched", "data": counts})
    await broadcast({"type": "config.changed", "data": {"changed": ["demo"], "config": load_config(repo)}})
    _audit(request, "demo.switch", "system", target_id=body.mode,
           target_name="完整演示数据" if body.mode == "full" else "空白环境", detail=counts)
    return {"ok": True, **counts}


@app.post("/api/nl/parse")
def nl_parse(request: Request, body: NlIn):
    require_admin_or_member(request)
    return nlp.parse_command(repo, body.text)


@app.post("/api/nl/execute")
async def nl_execute(request: Request, body: NlIn):
    require_admin_or_member(request)
    parsed = nlp.parse_command(repo, body.text)
    if not parsed["ok"]:
        return {**parsed, "executed": False, "results": []}
    if parsed["needsConfirm"] and not body.confirmed:
        return {**parsed, "executed": False, "results": [],
                "reply": parsed["reply"] + "（尚未执行）"}
    results = []
    for cmd in parsed["commands"]:
        result = await control.send({
            "deviceId": cmd["deviceId"], "capability": cmd["capability"],
            "value": cmd["value"], "source": "nl",
        })
        results.append({**result, "deviceName": cmd["deviceName"],
                        "capability": cmd["capability"], "value": cmd["value"]})
    failed = sum(1 for r in results if not r["ok"])
    device_map = {d["id"]: d for d in repo.list_devices()}
    _audit(request, "nl.execute", "nl", target_id=parsed["intent"].get("deviceType") or "nl",
           target_name=body.text[:80],
           detail={"text": body.text, "intent": parsed["intent"],
                   "commands": parsed["commands"],
                   "results": [{"deviceId": r["deviceId"],
                                "deviceName": r.get("deviceName"),
                                "capability": r.get("capability"), "value": r.get("value"),
                                "ok": r.get("ok"), "error": r.get("error")}
                               for r in results]},
           result="ok" if failed == 0 else "error")
    names = "、".join(dict.fromkeys(r.get("deviceName", r["deviceId"]) for r in results))
    reply = f"已执行：{names}" if failed == 0 else f"部分执行失败（{failed} 项），已记录审计日志"
    results_out = [{**r, "device": device_map.get(r["deviceId"])} for r in results]
    return {**parsed, "executed": True, "results": results_out, "reply": reply}


# ---------- 家具类型 ----------
@app.get("/api/furniture-types")
def furniture_types():
    return repo.furniture_types()


@app.post("/api/furniture-types", status_code=201)
async def furniture_type_add(request: Request, body: FurnitureTypeIn):
    require_admin(request)
    item = inventory.create_furniture_type(body.model_dump())
    await broadcast({"type": "furnitureType.created", "data": item})
    _audit(request, "furniture_type.create", "furniture_type", target_id=item["id"],
           target_name=item["name"], detail=item)
    return item


@app.patch("/api/furniture-types/{type_id}")
async def furniture_type_patch(request: Request, type_id: str, body: FurnitureTypePatch):
    require_admin(request)
    patch = body.model_dump(exclude_unset=True)
    item = inventory.update_furniture_type(type_id, patch)
    await broadcast({"type": "furnitureType.updated", "data": item})
    _audit(request, "furniture_type.update", "furniture_type", target_id=type_id,
           target_name=item["name"], detail={"patch": patch})
    return item


@app.delete("/api/furniture-types/{type_id}")
async def furniture_type_delete(request: Request, type_id: str):
    require_admin(request)
    item = repo.get_furniture_type(type_id)
    result = inventory.delete_furniture_type(type_id)
    await broadcast({"type": "furnitureType.deleted", "data": result})
    _audit(request, "furniture_type.delete", "furniture_type", target_id=type_id,
           target_name=item["name"] if item else type_id, detail=result)
    return {"ok": True, **result}


# ---------- 家具实例 ----------
@app.get("/api/furniture")
def furniture(room_id: str | None = None, type_id: str | None = None,
              q: str | None = None):
    return repo.list_furniture(room_id, type_id, q)


@app.post("/api/furniture", status_code=201)
async def furniture_add(request: Request, body: FurnitureIn):
    require_admin(request)
    item = inventory.create_furniture(body.model_dump())
    await broadcast({"type": "furniture.created", "data": item})
    _audit(request, "furniture.create", "furniture", target_id=item["id"],
           target_name=item["name"], room_id=item["roomId"], detail=item)
    return item


@app.patch("/api/furniture/{fid}")
async def furniture_patch(request: Request, fid: str, body: FurniturePatch):
    require_admin(request)
    patch = body.model_dump(exclude_unset=True)
    item = inventory.update_furniture(fid, patch)
    await broadcast({"type": "furniture.updated", "data": item})
    _audit(request, "furniture.update", "furniture", target_id=fid,
           target_name=item["name"], room_id=item["roomId"], detail={"patch": patch})
    return item


@app.delete("/api/furniture/{fid}")
async def furniture_delete(request: Request, fid: str):
    require_admin(request)
    item = repo.get_furniture(fid)
    result = inventory.delete_furniture(fid)
    await broadcast({"type": "furniture.deleted", "data": result})
    _audit(request, "furniture.delete", "furniture", target_id=fid,
           target_name=item["name"] if item else fid,
           room_id=item["roomId"] if item else None, detail=result)
    return {"ok": True, **result}


# ---------- 导入导出 ----------
def _refresh_drivers() -> None:
    for device_id in list(drivers.all().keys()):
        drivers.unregister(device_id)
    for device in repo.list_devices():
        drivers.register(device)


@app.get("/api/export")
def export_all(request: Request):
    require_admin(request)
    return repo.export_snapshot()


@app.get("/api/export/{kind}.csv")
def export_csv(request: Request, kind: str):
    require_admin(request)
    content = transfer.export_csv(repo, kind)
    return Response(content=content, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{kind}.csv"'})


@app.post("/api/import")
async def import_json(request: Request, payload: dict = Body(...)):
    require_admin(request)
    counts = transfer.import_payload(repo, payload)
    _refresh_drivers()
    await broadcast({"type": "data.imported", "data": counts})
    _audit(request, "data.import", "system", target_id="snapshot", target_name="JSON 快照",
           detail=counts)
    return {"ok": True, **counts}


@app.post("/api/import/csv")
async def import_csv(request: Request, body: CsvImportIn):
    require_admin(request)
    payload = transfer.parse_csv(body.kind, body.content)
    counts = transfer.import_payload(repo, payload, include_state=False)
    if body.kind == "devices":
        _refresh_drivers()
    await broadcast({"type": "data.imported", "data": counts})
    _audit(request, "data.import", "system", target_id=f"csv:{body.kind}",
           target_name=f"CSV 导入（{body.kind}）", detail=counts)
    return {"ok": True, **counts}


@app.websocket("/ws/state")
async def ws_state(ws: WebSocket):
    await ws.accept()
    if auth.auth_required():
        # 令牌放首帧而不是 URL 查询串，避免进入访问日志与浏览器历史。
        try:
            frame = await asyncio.wait_for(ws.receive_json(), timeout=5)
        except Exception:
            await ws.close(code=1008)
            return
        token = frame.get("token") if isinstance(frame, dict) and frame.get("type") == "auth" else None
        payload = auth.verify_token(token if isinstance(token, str) else "")
        user = repo.get_user(payload["sub"]) if payload and isinstance(payload.get("sub"), str) else None
        if (not payload or user is None
                or int(user.get("token_version") or 1) != int(payload.get("ver", 0))):
            await ws.close(code=1008)
            return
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
