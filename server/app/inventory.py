# -*- coding: utf-8 -*-
"""资产服务层：房间、设备、家具类型与家具实例的校验与编排。

边界校验集中在此，Repository 只负责持久化；错误以 DomainError 抛出，
由入口层统一映射为 HTTP 状态码，避免路由里堆叠判断。
"""
from __future__ import annotations

import copy
import re
import uuid

from . import catalog
from .drivers import DriverRegistry
from .errors import DomainError
from .repository import Repository

CANVAS_W, CANVAS_H = 1200, 800
NAME_MAX = 40
ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")
TYPE_SIZE_MIN, TYPE_SIZE_MAX = 10, 600


def _name(value, label: str = "名称") -> str:
    if not isinstance(value, str) or not value.strip():
        raise DomainError("INVALID_NAME", f"{label}不能为空")
    name = value.strip()
    if len(name) > NAME_MAX:
        raise DomainError("INVALID_NAME", f"{label}不能超过 {NAME_MAX} 个字符")
    return name


def _number(value) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise DomainError("INVALID_GEOMETRY", "坐标必须是数字")
    return round(float(value), 1)


def _cross(o, a, b) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _self_intersects(points: list[list[float]]) -> bool:
    """检查非相邻边是否严格相交，拒绝自交多边形。"""
    n = len(points)
    for i in range(n):
        a, b = points[i], points[(i + 1) % n]
        for j in range(i + 1, n):
            if j == i or (j + 1) % n == i or (i + 1) % n == j:
                continue
            c, d = points[j], points[(j + 1) % n]
            d1 = _cross(c, d, a)
            d2 = _cross(c, d, b)
            d3 = _cross(a, b, c)
            d4 = _cross(a, b, d)
            if ((d1 > 0) != (d2 > 0)) and ((d3 > 0) != (d4 > 0)) \
                    and d1 != 0 and d2 != 0 and d3 != 0 and d4 != 0:
                return True
    return False


def _polygon(value) -> list[list[float]]:
    if not isinstance(value, list) or len(value) < 3:
        raise DomainError("INVALID_GEOMETRY", "房间多边形至少需要 3 个顶点")
    points: list[list[float]] = []
    for item in value:
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            raise DomainError("INVALID_GEOMETRY", "多边形顶点格式应为 [x, y]")
        x, y = _number(item[0]), _number(item[1])
        if not (0 <= x <= CANVAS_W and 0 <= y <= CANVAS_H):
            raise DomainError("INVALID_GEOMETRY", f"坐标需在 0–{CANVAS_W} / 0–{CANVAS_H} 范围内")
        points.append([x, y])
    if _self_intersects(points):
        raise DomainError("INVALID_GEOMETRY", "房间多边形不能自交")
    area = abs(sum(points[i][0] * points[(i + 1) % len(points)][1]
                   - points[(i + 1) % len(points)][0] * points[i][1]
                   for i in range(len(points)))) / 2
    if area < 100:
        raise DomainError("INVALID_GEOMETRY", "房间面积过小，请检查多边形顶点")
    return points


def _walls(value, polygon: list[list[float]]) -> list[list[float]]:
    if value is None:
        return catalog.walls_from_polygon(polygon)
    if not isinstance(value, list):
        raise DomainError("INVALID_GEOMETRY", "墙体应为线段数组")
    walls: list[list[float]] = []
    for item in value:
        if not isinstance(item, (list, tuple)) or len(item) != 4:
            raise DomainError("INVALID_GEOMETRY", "墙段格式应为 [x1, y1, x2, y2]")
        x1, y1, x2, y2 = (_number(v) for v in item)
        if not (0 <= x1 <= CANVAS_W and 0 <= x2 <= CANVAS_W
                and 0 <= y1 <= CANVAS_H and 0 <= y2 <= CANVAS_H):
            raise DomainError("INVALID_GEOMETRY", "墙段坐标超出画布范围")
        if x1 == x2 and y1 == y2:
            raise DomainError("INVALID_GEOMETRY", "墙段长度不能为 0")
        walls.append([x1, y1, x2, y2])
    return walls


def _size(value, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise DomainError("INVALID_SIZE", f"{label}必须是整数厘米")
    if not (TYPE_SIZE_MIN <= value <= TYPE_SIZE_MAX):
        raise DomainError("INVALID_SIZE", f"{label}需在 {TYPE_SIZE_MIN}–{TYPE_SIZE_MAX} cm 之间")
    return value


class InventoryService:
    def __init__(self, repo: Repository, drivers: DriverRegistry):
        self.repo = repo
        self.drivers = drivers

    # ---------- 房间 ----------
    def create_room(self, data: dict) -> dict:
        name = _name(data.get("name"), "房间名称")
        if self.repo.room_name_exists(name):
            raise DomainError("ROOM_NAME_EXISTS", f"房间名称「{name}」已存在", 409)
        polygon = _polygon(data.get("polygon"))
        room = {
            "id": self.repo.next_room_id(),
            "name": name,
            "polygon": polygon,
            "walls": _walls(data.get("walls"), polygon),
            "sort": int(data.get("sort") or self.repo.next_room_sort()),
        }
        return self.repo.create_room(room)

    def update_room(self, room_id: str, data: dict) -> dict:
        if self.repo.get_room(room_id) is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        patch: dict = {}
        if "name" in data:
            name = _name(data["name"], "房间名称")
            if self.repo.room_name_exists(name, exclude_id=room_id):
                raise DomainError("ROOM_NAME_EXISTS", f"房间名称「{name}」已存在", 409)
            patch["name"] = name
        if "polygon" in data:
            polygon = _polygon(data["polygon"])
            patch["polygon"] = polygon
            patch["walls"] = _walls(data.get("walls"), polygon)
        elif "walls" in data:
            polygon = self.repo.get_room(room_id)["polygon"]
            patch["walls"] = _walls(data["walls"], polygon)
        if "sort" in data and data["sort"] is not None:
            patch["sort"] = int(data["sort"])
        room = self.repo.update_room(room_id, patch)
        if room is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        return room

    def delete_room(self, room_id: str) -> dict:
        room = self.repo.get_room(room_id)
        if room is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        usage = self.repo.room_usage(room_id)
        if usage["devices"] or usage["furniture"]:
            raise DomainError(
                "ROOM_NOT_EMPTY",
                f"房间「{room['name']}」仍有 {usage['devices']} 台设备、"
                f"{usage['furniture']} 件家具，请先迁移或删除",
                409,
            )
        self.repo.delete_room(room_id)
        return {"roomId": room_id}

    # ---------- 设备 ----------
    @staticmethod
    def device_types() -> list[dict]:
        return [
            {"type": typ, "name": catalog.TYPE_NAMES.get(typ, typ),
             "capabilities": caps, "modes": catalog.MODE_ENUMS.get(typ, []),
             "state": catalog.INITIAL_STATE.get(typ, {})}
            for typ, caps in catalog.TYPE_CAPS.items()
        ]

    def create_device(self, data: dict) -> dict:
        room_id = data.get("roomId")
        if not isinstance(room_id, str) or self.repo.get_room(room_id) is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        typ = data.get("type")
        if typ not in catalog.TYPE_CAPS:
            raise DomainError("DEVICE_TYPE_UNSUPPORTED", "未知设备类型", 400)
        name = _name(data.get("name") or catalog.TYPE_NAMES.get(typ, typ), "设备名称")
        device_id = data.get("id") or self._new_device_id(typ, room_id)
        if not ID_RE.match(device_id):
            raise DomainError("INVALID_DEVICE_ID", "设备 ID 只能包含字母、数字、下划线、点和连字符")
        if self.repo.device_exists(device_id):
            raise DomainError("DEVICE_ID_EXISTS", f"设备 ID「{device_id}」已存在", 409)
        device = {
            "id": device_id, "roomId": room_id, "name": name, "type": typ,
            "capabilities": list(catalog.TYPE_CAPS[typ]),
            "driver": "sim",
            "state": copy.deepcopy(catalog.INITIAL_STATE.get(typ, {})),
        }
        created = self.repo.create_device(device)
        self.drivers.register(created)
        return created

    def _new_device_id(self, typ: str, room_id: str) -> str:
        while True:
            candidate = f"{typ}.{room_id.lower()}.{uuid.uuid4().hex[:4]}"
            if not self.repo.device_exists(candidate):
                return candidate

    def update_device(self, device_id: str, data: dict) -> dict:
        patch: dict = {}
        if "name" in data:
            patch["name"] = _name(data["name"], "设备名称")
        if "roomId" in data:
            room_id = data["roomId"]
            if not isinstance(room_id, str) or self.repo.get_room(room_id) is None:
                raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
            patch["roomId"] = room_id
        device = self.repo.update_device(device_id, patch)
        if device is None:
            raise DomainError("DEVICE_NOT_FOUND", "设备不存在", 404)
        return device

    def delete_device(self, device_id: str) -> dict:
        if not self.repo.delete_device(device_id):
            raise DomainError("DEVICE_NOT_FOUND", "设备不存在", 404)
        self.drivers.unregister(device_id)
        return {"deviceId": device_id}

    # ---------- 家具类型 ----------
    def create_furniture_type(self, data: dict) -> dict:
        name = _name(data.get("name"), "类型名称")
        item = {
            "id": data.get("id") or self._new_furniture_type_id(),
            "name": name,
            "w": _size(data.get("w"), "宽度"),
            "h": _size(data.get("h"), "深度"),
        }
        if not ID_RE.match(item["id"]):
            raise DomainError("INVALID_TYPE_ID", "类型 ID 只能包含字母、数字、下划线、点和连字符")
        if self.repo.get_furniture_type(item["id"]):
            raise DomainError("FURNITURE_TYPE_EXISTS", f"类型 ID「{item['id']}」已存在", 409)
        return self.repo.create_furniture_type(item)

    def _new_furniture_type_id(self) -> str:
        while True:
            candidate = "ft-" + uuid.uuid4().hex[:6]
            if self.repo.get_furniture_type(candidate) is None:
                return candidate

    def update_furniture_type(self, type_id: str, data: dict) -> dict:
        patch: dict = {}
        if "name" in data:
            patch["name"] = _name(data["name"], "类型名称")
        if "w" in data:
            patch["w"] = _size(data["w"], "宽度")
        if "h" in data:
            patch["h"] = _size(data["h"], "深度")
        item = self.repo.update_furniture_type(type_id, patch)
        if item is None:
            raise DomainError("FURNITURE_TYPE_NOT_FOUND", "家具类型不存在", 404)
        return item

    def delete_furniture_type(self, type_id: str) -> dict:
        if self.repo.get_furniture_type(type_id) is None:
            raise DomainError("FURNITURE_TYPE_NOT_FOUND", "家具类型不存在", 404)
        used = self.repo.furniture_type_usage(type_id)
        if used:
            raise DomainError("FURNITURE_TYPE_IN_USE",
                              f"该类型仍被 {used} 件家具引用，请先删除家具", 409)
        self.repo.delete_furniture_type(type_id)
        return {"typeId": type_id}

    # ---------- 家具实例 ----------
    def _validate_binding(self, device_id: str | None, room_id: str,
                          exclude_fid: str | None = None) -> None:
        if not device_id:
            return
        device = self.repo.get_device(device_id)
        if device is None:
            raise DomainError("DEVICE_NOT_FOUND", "绑定的设备不存在", 404)
        if device["roomId"] != room_id:
            raise DomainError("DEVICE_ROOM_MISMATCH", "设备与家具不在同一房间", 409)
        for item in self.repo.list_furniture():
            if item["id"] != exclude_fid and item["deviceId"] == device_id:
                raise DomainError("DEVICE_ALREADY_BOUND", "该设备已绑定其他家具", 409)

    def create_furniture(self, data: dict) -> dict:
        room_id = data.get("roomId")
        if not isinstance(room_id, str) or self.repo.get_room(room_id) is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        type_id = data.get("typeId")
        furniture_type = self.repo.get_furniture_type(type_id) if isinstance(type_id, str) else None
        if furniture_type is None:
            raise DomainError("FURNITURE_TYPE_NOT_FOUND", "家具类型不存在", 404)
        device_id = data.get("deviceId")
        self._validate_binding(device_id, room_id)
        name = _name(data.get("name") or furniture_type["name"], "家具名称")
        x, y = _number(data.get("x", 0)), _number(data.get("y", 0))
        if not (0 <= x <= CANVAS_W and 0 <= y <= CANVAS_H):
            raise DomainError("INVALID_GEOMETRY", "家具坐标超出画布范围")
        rotation = data.get("rotation", 0)
        if isinstance(rotation, bool) or not isinstance(rotation, int):
            raise DomainError("INVALID_GEOMETRY", "旋转角必须是整数")
        payload = {"roomId": room_id, "typeId": type_id, "name": name,
                   "x": x, "y": y, "rotation": rotation % 360, "deviceId": device_id}
        return self.repo.add_furniture(payload)

    def update_furniture(self, fid: str, data: dict) -> dict:
        current = self.repo.get_furniture(fid)
        if current is None:
            raise DomainError("FURNITURE_NOT_FOUND", "家具不存在", 404)
        room_id = data.get("roomId", current["roomId"])
        if not isinstance(room_id, str) or self.repo.get_room(room_id) is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        device_id = data.get("deviceId", current["deviceId"])
        self._validate_binding(device_id, room_id, exclude_fid=fid)
        if "name" in data:
            data = {**data, "name": _name(data["name"], "家具名称")}
        furniture = self.repo.update_furniture(fid, data)
        if furniture is None:
            raise DomainError("FURNITURE_NOT_FOUND", "家具不存在", 404)
        return furniture

    def delete_furniture(self, fid: str) -> dict:
        if not self.repo.delete_furniture(fid):
            raise DomainError("FURNITURE_NOT_FOUND", "家具不存在", 404)
        return {"furnitureId": fid}
