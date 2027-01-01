# -*- coding: utf-8 -*-
"""资产服务层：房间、设备、家具类型与家具实例的校验与编排。

边界校验集中在此，Repository 只负责持久化；错误以 DomainError 抛出，
由入口层统一映射为 HTTP 状态码，避免路由里堆叠判断。
"""
from __future__ import annotations

import copy
import math
import re
import uuid

from shapely.geometry import Polygon

from . import catalog
from .drivers import DriverRegistry
from .errors import DomainError
from .repository import Repository

CANVAS_W, CANVAS_H = 1200, 800
NAME_MAX = 40
ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")
ICON_RE = re.compile(r"^[a-z0-9_-]{1,24}$")
TYPE_SIZE_MIN, TYPE_SIZE_MAX = 10, 600


def _icon(value, default: str = "generic") -> str:
    """图标标识：允许自定义 key，前端对未知 key 回退通用图形。"""
    if value is None or value == "":
        return default
    if not isinstance(value, str) or not ICON_RE.match(value):
        raise DomainError("INVALID_ICON",
                          "图标标识只能包含小写字母、数字、下划线和连字符（最长 24 位）")
    return value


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


def _on_segment(px: float, py: float, a, b) -> bool:
    cross = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])
    if abs(cross) > 1e-6:
        return False
    return (min(a[0], b[0]) - 1e-6 <= px <= max(a[0], b[0]) + 1e-6
            and min(a[1], b[1]) - 1e-6 <= py <= max(a[1], b[1]) + 1e-6)


def _point_in_polygon(px: float, py: float, polygon: list[list[float]],
                      allow_boundary: bool = True) -> bool:
    """射线法判断点是否在多边形内；allow_boundary 控制边界点是否算作内部。"""
    n = len(polygon)
    for i in range(n):
        a, b = polygon[i], polygon[(i + 1) % n]
        if _on_segment(px, py, a, b):
            return allow_boundary
    inside = False
    j = n - 1
    for i in range(n):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        if (yi > py) != (yj > py):
            t = (py - yi) / (yj - yi)
            if px < xi + t * (xj - xi):
                inside = not inside
        j = i
    return inside


def _proper_cross(a, b, c, d) -> bool:
    """两条线段在内部严格相交（忽略共线与端点接触）。"""
    d1 = _cross(c, d, a)
    d2 = _cross(c, d, b)
    d3 = _cross(a, b, c)
    d4 = _cross(a, b, d)
    if any(abs(v) < 1e-9 for v in (d1, d2, d3, d4)):
        return False
    return ((d1 > 0) != (d2 > 0)) and ((d3 > 0) != (d4 > 0))


def _centroid(polygon: list[list[float]]) -> tuple[float, float]:
    return (sum(p[0] for p in polygon) / len(polygon),
            sum(p[1] for p in polygon) / len(polygon))


def _polygons_overlap(a: list[list[float]], b: list[list[float]]) -> bool:
    """判断两个房间多边形内部是否重叠；共墙、共边不算重叠。"""
    n, m = len(a), len(b)
    for i in range(n):
        for j in range(m):
            if _proper_cross(a[i], a[(i + 1) % n], b[j], b[(j + 1) % m]):
                return True
    if any(_point_in_polygon(p[0], p[1], b, allow_boundary=False) for p in a):
        return True
    if any(_point_in_polygon(p[0], p[1], a, allow_boundary=False) for p in b):
        return True
    ca, cb = _centroid(a), _centroid(b)
    return (_point_in_polygon(ca[0], ca[1], b, allow_boundary=False)
            or _point_in_polygon(cb[0], cb[1], a, allow_boundary=False))


def _furniture_corners(x: float, y: float, w: float, h: float,
                       rotation: float) -> list[tuple[float, float]]:
    cx, cy = x + w / 2, y + h / 2
    rad = math.radians(rotation)
    cos, sin = math.cos(rad), math.sin(rad)
    return [(cx + (px - cx) * cos - (py - cy) * sin,
             cy + (px - cx) * sin + (py - cy) * cos)
            for px, py in ((x, y), (x + w, y), (x + w, y + h), (x, y + h))]


def _furniture_fits(x: float, y: float, w: float, h: float, rotation: float,
                    polygon: list[list[float]]) -> bool:
    corners = _furniture_corners(x, y, w, h, rotation)
    if not all(_point_in_polygon(px, py, polygon) for px, py in corners):
        return False
    cx = sum(p[0] for p in corners) / 4
    cy = sum(p[1] for p in corners) / 4
    return _point_in_polygon(cx, cy, polygon)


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


CARVE_SHARED_MIN = 5.0


def _simplify_collinear(points: list[list[float]]) -> list[list[float]]:
    """去掉重复点与共线中间点，避免布尔运算留下多余顶点。"""
    cleaned: list[list[float]] = []
    for point in points:
        if not cleaned or point != cleaned[-1]:
            cleaned.append(point)
    if len(cleaned) > 1 and cleaned[0] == cleaned[-1]:
        cleaned.pop()
    changed = True
    while changed and len(cleaned) > 3:
        changed = False
        result: list[list[float]] = []
        n = len(cleaned)
        for i, point in enumerate(cleaned):
            prev = cleaned[(i - 1) % n]
            nxt = cleaned[(i + 1) % n]
            if abs(_cross(prev, point, nxt)) < 1e-6:
                changed = True
                continue
            result.append(point)
        if len(result) >= 3:
            cleaned = result
        else:
            break
    return cleaned


def _carve_remaining(parent: list[list[float]],
                     child: list[list[float]]) -> list[list[float]]:
    """从父房间划分子房间，返回父房间剩余轮廓。

    只支持贴墙/贴角划分：子房间必须与父房间共享至少一段墙边，
    划分后父房间仍是单个简单多边形，不产生洞。
    """
    parent_shape = Polygon(parent)
    child_shape = Polygon(child)
    if not parent_shape.is_valid or not child_shape.is_valid:
        raise DomainError("INVALID_GEOMETRY", "房间多边形无效")
    if not parent_shape.covers(child_shape):
        raise DomainError("ROOM_CARVE_OUTSIDE", "新房间必须完全位于父房间内", 409)
    shared = parent_shape.boundary.intersection(child_shape.boundary).length
    if shared < CARVE_SHARED_MIN:
        raise DomainError("ROOM_CARVE_NOT_TOUCHING",
                          "新房间至少要贴住父房间的一段墙边", 409)
    remaining = parent_shape.difference(child_shape)
    if remaining.is_empty or remaining.area < 100:
        raise DomainError("ROOM_CARVE_TOO_SMALL", "划分后父房间面积过小", 409)
    if remaining.geom_type == "MultiPolygon":
        raise DomainError("ROOM_CARVE_SPLITS",
                          "划分后父房间会被分成多块，请调整形状或改用拆分", 409)
    if remaining.geom_type != "Polygon":
        raise DomainError("INVALID_GEOMETRY", "划分结果不是有效房间")
    if len(remaining.interiors) > 0:
        raise DomainError("ROOM_CARVE_HOLE",
                          "新房间不能完全悬空在房间中间，请贴住至少一段墙边", 409)
    points = [[round(x, 1), round(y, 1)] for x, y in list(remaining.exterior.coords)[:-1]]
    return _simplify_collinear(points)


def _merge_parent(parent: list[list[float]],
                  child: list[list[float]]) -> list[list[float]] | None:
    """删除划分的子房间时，把区域并回父房间；无法合并时返回 None。"""
    merged = Polygon(parent).union(Polygon(child))
    if merged.geom_type != "Polygon" or len(merged.interiors) > 0:
        return None
    points = [[round(x, 1), round(y, 1)] for x, y in list(merged.exterior.coords)[:-1]]
    cleaned = _simplify_collinear(points)
    try:
        return _polygon(cleaned)
    except DomainError:
        return None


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
    def _ensure_no_overlap(self, polygon: list[list[float]],
                           exclude_id: str | None = None,
                           floor_id: str = "F1") -> None:
        for existing in self.repo.list_rooms():
            if existing["id"] == exclude_id:
                continue
            if (existing.get("floorId") or "F1") != floor_id:
                continue
            if _polygons_overlap(polygon, existing["polygon"]):
                raise DomainError("ROOM_OVERLAP",
                                  f"房间范围与「{existing['name']}」重叠", 409)

    def _ensure_furniture_fits(self, room_id: str,
                               polygon: list[list[float]]) -> None:
        for item in self.repo.list_furniture(room_id):
            ftype = self.repo.get_furniture_type(item["typeId"])
            if ftype is None:
                continue
            if not _furniture_fits(item["x"], item["y"], ftype["w"], ftype["h"],
                                   item["rotation"], polygon):
                raise DomainError(
                    "ROOM_FURNITURE_OUT_OF_BOUNDS",
                    f"家具「{item['name']}」将超出新房间范围，请先移动或删除", 409)

    def create_room(self, data: dict) -> dict:
        name = _name(data.get("name"), "房间名称")
        if self.repo.room_name_exists(name):
            raise DomainError("ROOM_NAME_EXISTS", f"房间名称「{name}」已存在", 409)
        polygon = _polygon(data.get("polygon"))
        floor_id = data.get("floorId") or "F1"
        if self.repo.get_floor(floor_id) is None:
            raise DomainError("FLOOR_NOT_FOUND", "楼层不存在", 404)
        self._ensure_no_overlap(polygon, floor_id=floor_id)
        room = {
            "id": self.repo.next_room_id(),
            "name": name,
            "polygon": polygon,
            "walls": _walls(data.get("walls"), polygon),
            "sort": int(data.get("sort") or self.repo.next_room_sort()),
            "floorId": floor_id,
        }
        return self.repo.create_room(room)

    def carve_room(self, room_id: str, data: dict) -> dict:
        """从现有房间划分一块贴墙区域作为新房间。"""
        parent = self.repo.get_room(room_id)
        if parent is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        name = _name(data.get("name"), "房间名称")
        if self.repo.room_name_exists(name):
            raise DomainError("ROOM_NAME_EXISTS", f"房间名称「{name}」已存在", 409)
        child_polygon = _polygon(data.get("polygon"))
        remaining = _polygon(_carve_remaining(parent["polygon"], child_polygon))

        child_shape = Polygon(child_polygon)
        types = {t["id"]: t for t in self.repo.furniture_types()}
        conflicts: list[str] = []
        for item in self.repo.list_furniture(room_id=room_id):
            ftype = types.get(item["typeId"])
            corners = _furniture_corners(
                item["x"], item["y"],
                ftype["w"] if ftype else 60, ftype["h"] if ftype else 60,
                item["rotation"])
            if Polygon(corners).intersection(child_shape).area > 1:
                conflicts.append(item["name"])
        if conflicts:
            names = "、".join(conflicts[:3]) + ("等" if len(conflicts) > 3 else "")
            raise DomainError("ROOM_CARVE_OCCUPIED",
                              f"划分区域内有家具：{names}，请先移出或调整位置", 409)

        child = {
            "id": self.repo.next_room_id(),
            "name": name,
            "polygon": child_polygon,
            "walls": _walls(None, child_polygon),
            "sort": self.repo.next_room_sort(),
            "parentId": room_id,
            "floorId": parent.get("floorId") or "F1",
        }
        self.repo.carve_room(
            room_id,
            {"polygon": remaining, "walls": _walls(None, remaining)},
            child)
        return {"parent": self.repo.get_room(room_id), "room": child}

    def update_room(self, room_id: str, data: dict) -> dict:
        if self.repo.get_room(room_id) is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        patch: dict = {}
        if "name" in data:
            name = _name(data["name"], "房间名称")
            if self.repo.room_name_exists(name, exclude_id=room_id):
                raise DomainError("ROOM_NAME_EXISTS", f"房间名称「{name}」已存在", 409)
            patch["name"] = name
        current = self.repo.get_room(room_id)
        target_floor = data.get("floorId") or current.get("floorId") or "F1"
        if "polygon" in data:
            polygon = _polygon(data["polygon"])
            self._ensure_no_overlap(polygon, exclude_id=room_id, floor_id=target_floor)
            self._ensure_furniture_fits(room_id, polygon)
            patch["polygon"] = polygon
            patch["walls"] = _walls(data.get("walls"), polygon)
        elif "walls" in data:
            polygon = current["polygon"]
            patch["walls"] = _walls(data["walls"], polygon)
        if "sort" in data and data["sort"] is not None:
            patch["sort"] = int(data["sort"])
        if "floorId" in data and data["floorId"]:
            if self.repo.get_floor(data["floorId"]) is None:
                raise DomainError("FLOOR_NOT_FOUND", "楼层不存在", 404)
            if data["floorId"] != (current.get("floorId") or "F1"):
                self._ensure_no_overlap(current["polygon"], exclude_id=room_id,
                                        floor_id=data["floorId"])
            patch["floorId"] = data["floorId"]
        room = self.repo.update_room(room_id, patch)
        if room is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        return room

    def _infer_parent(self, room: dict) -> dict | None:
        """兼容旧数据：没有 parent_id 的划分房间，按“外框包含 + 共享墙”推断父房间。"""
        child = Polygon(room["polygon"])
        cb = child.bounds
        candidates: list[dict] = []
        for other in self.repo.list_rooms():
            if other["id"] == room["id"]:
                continue
            if (other.get("floorId") or "F1") != (room.get("floorId") or "F1"):
                continue
            shape = Polygon(other["polygon"])
            ob = shape.bounds
            if not (ob[0] - 1 <= cb[0] and ob[1] - 1 <= cb[1]
                    and ob[2] + 1 >= cb[2] and ob[3] + 1 >= cb[3]):
                continue
            if shape.boundary.intersection(child.boundary).length < CARVE_SHARED_MIN:
                continue
            if _merge_parent(other["polygon"], room["polygon"]):
                candidates.append(other)
        return candidates[0] if len(candidates) == 1 else None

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
        parent_id = room.get("parentId")
        parent = self.repo.get_room(parent_id) if parent_id else None
        if parent is None:
            parent = self._infer_parent(room)
        merged = _merge_parent(parent["polygon"], room["polygon"]) if parent else None
        if merged:
            self.repo.delete_room_merging(
                room_id, parent["id"],
                {"polygon": merged, "walls": _walls(None, merged)})
        else:
            self.repo.delete_room(room_id)
        return {"roomId": room_id, "mergedInto": parent["id"] if merged else None}

    # ---------- 楼层与门窗 ----------
    def create_floor(self, data: dict) -> dict:
        name = _name(data.get("name"), "楼层名称")
        floors = self.repo.list_floors()
        floor_id = data.get("id")
        if not floor_id:
            nums = [int(f["id"][1:]) for f in floors
                    if f["id"].startswith("F") and f["id"][1:].isdigit()]
            floor_id = f"F{max(nums, default=0) + 1}"
        if not isinstance(floor_id, str) or not re.match(r"^F[0-9]{1,3}$", floor_id):
            raise DomainError("INVALID_FLOOR_ID", "楼层 ID 应为 F1、F2 这类格式", 400)
        if self.repo.get_floor(floor_id) is not None:
            raise DomainError("FLOOR_EXISTS", f"楼层「{floor_id}」已存在", 409)
        sort = data.get("sort")
        if sort is None:
            sort = max([int(f["sort"]) for f in floors] or [0]) + 1
        elevation = _number(data.get("elevation", 0))
        return self.repo.add_floor({"id": floor_id, "name": name,
                                    "sort": int(sort), "elevation": elevation})

    def update_floor(self, floor_id: str, data: dict) -> dict:
        patch: dict = {}
        if "name" in data:
            patch["name"] = _name(data["name"], "楼层名称")
        if "sort" in data and data["sort"] is not None:
            patch["sort"] = int(data["sort"])
        if "elevation" in data and data["elevation"] is not None:
            patch["elevation"] = _number(data["elevation"])
        item = self.repo.update_floor(floor_id, patch)
        if item is None:
            raise DomainError("FLOOR_NOT_FOUND", "楼层不存在", 404)
        return item

    def delete_floor(self, floor_id: str) -> dict:
        if self.repo.get_floor(floor_id) is None:
            raise DomainError("FLOOR_NOT_FOUND", "楼层不存在", 404)
        count = self.repo.floor_usage(floor_id)
        if count:
            raise DomainError("FLOOR_NOT_EMPTY", f"楼层仍有 {count} 个房间，不能删除", 409)
        self.repo.delete_floor(floor_id)
        return {"floorId": floor_id}

    def list_openings(self, room_id: str | None = None) -> list[dict]:
        return self.repo.list_openings(room_id)

    def _validate_opening(self, data: dict) -> dict:
        room_id = data.get("roomId")
        if not isinstance(room_id, str) or self.repo.get_room(room_id) is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        kind = data.get("kind")
        if kind not in ("door", "window"):
            raise DomainError("INVALID_OPENING", "门窗类型只能是 door 或 window", 400)
        x1, y1 = _number(data.get("x1")), _number(data.get("y1"))
        x2, y2 = _number(data.get("x2")), _number(data.get("y2"))
        if not (0 <= x1 <= CANVAS_W and 0 <= x2 <= CANVAS_W
                and 0 <= y1 <= CANVAS_H and 0 <= y2 <= CANVAS_H):
            raise DomainError("INVALID_GEOMETRY", "门窗坐标超出画布范围", 400)
        if math.hypot(x2 - x1, y2 - y1) < 10:
            raise DomainError("INVALID_GEOMETRY", "门窗宽度过小", 400)
        swing = int(data.get("swing", 1))
        if swing not in (-1, 1):
            raise DomainError("INVALID_OPENING", "swing 只能是 1 或 -1", 400)
        return {"roomId": room_id, "kind": kind, "x1": x1, "y1": y1,
                "x2": x2, "y2": y2, "swing": swing}

    def create_opening(self, data: dict) -> dict:
        item = self._validate_opening(data)
        oid = data.get("id") or f"{'d' if item['kind'] == 'door' else 'w'}{uuid.uuid4().hex[:8]}"
        if self.repo.get_opening(oid) is not None:
            raise DomainError("OPENING_EXISTS", f"门窗 ID「{oid}」已存在", 409)
        return self.repo.add_opening({"id": oid, **item})

    def update_opening(self, opening_id: str, data: dict) -> dict:
        current = self.repo.get_opening(opening_id)
        if current is None:
            raise DomainError("OPENING_NOT_FOUND", "门窗不存在", 404)
        merged = {**current, **{k: v for k, v in data.items() if v is not None}}
        item = self._validate_opening(merged)
        updated = self.repo.update_opening(opening_id, item)
        if updated is None:
            raise DomainError("OPENING_NOT_FOUND", "门窗不存在", 404)
        return updated

    def delete_opening(self, opening_id: str) -> dict:
        if not self.repo.delete_opening(opening_id):
            raise DomainError("OPENING_NOT_FOUND", "门窗不存在", 404)
        return {"openingId": opening_id}

    def apply_realistic_template(self) -> dict:
        template = catalog.REALISTIC_TEMPLATE
        rooms = template["rooms"]
        openings = template["openings"]
        furniture = template["furniture"]
        types = {t["id"]: t for t in self.repo.furniture_types()}
        rooms_by_id = {r["id"]: r for r in self.repo.list_rooms()}
        for item in rooms:
            if item["id"] not in rooms_by_id:
                raise DomainError("TEMPLATE_ROOM_MISSING", f"缺少房间 {item['id']}，无法应用模板", 409)
        for row in furniture:
            ftype = types.get(row[2])
            room = next((r for r in rooms if r["id"] == row[1]), None)
            if ftype is None or room is None:
                continue
            if not _furniture_fits(row[4], row[5], ftype["w"], ftype["h"],
                                   row[6], room["polygon"]):
                raise DomainError("TEMPLATE_INVALID", f"模板家具 {row[0]} 超出房间", 500)
        return self.repo.apply_template(rooms, openings, furniture)

    # ---------- 设备 ----------
    @staticmethod
    def device_types() -> list[dict]:
        return [
            {"type": typ, "name": catalog.TYPE_NAMES.get(typ, typ),
             "capabilities": caps, "modes": catalog.MODE_ENUMS.get(typ, []),
             "state": catalog.INITIAL_STATE.get(typ, {}),
             **catalog.device_meta(typ)}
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
        current = self.repo.get_device(device_id)
        if current is None:
            raise DomainError("DEVICE_NOT_FOUND", "设备不存在", 404)
        patch: dict = {}
        if "name" in data:
            patch["name"] = _name(data["name"], "设备名称")
        if "roomId" in data:
            room_id = data["roomId"]
            if not isinstance(room_id, str) or self.repo.get_room(room_id) is None:
                raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
            patch["roomId"] = room_id
        target_room_id = patch.get("roomId", current["roomId"])
        if data.get("auto"):
            # 恢复自动落位：清空手动坐标，渲染时回到按挂载方式自动归位
            patch["x"] = None
            patch["y"] = None
        elif "x" in data or "y" in data:
            room = self.repo.get_room(target_room_id)
            if room is None:
                raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
            x = _number(data["x"]) if data.get("x") is not None else current.get("x")
            y = _number(data["y"]) if data.get("y") is not None else current.get("y")
            if x is None or y is None:
                raise DomainError("INVALID_GEOMETRY", "设备位置需要同时提供 x 和 y")
            if not data.get("free") and not _point_in_polygon(x, y, room["polygon"]):
                raise DomainError("DEVICE_OUT_OF_ROOM", "设备位置超出房间范围", 400)
            patch["x"] = x
            patch["y"] = y
        elif target_room_id != current["roomId"]:
            patch["x"] = None
            patch["y"] = None
        if data.get("rotation") is not None:
            patch["rotation"] = _number(data["rotation"]) % 360
        unbound: list[dict] = []
        if patch.get("roomId", current["roomId"]) != current["roomId"]:
            # 设备换房后无法继续与旧房间家具保持绑定，自动解绑并回传明细。
            for item in self.repo.list_furniture():
                if item["deviceId"] == device_id:
                    self.repo.update_furniture(item["id"], {"deviceId": None})
                    unbound.append({"id": item["id"], "name": item["name"]})
        device = self.repo.update_device(device_id, patch)
        if device is None:
            raise DomainError("DEVICE_NOT_FOUND", "设备不存在", 404)
        return {**device, "unboundFurniture": unbound}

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
            "icon": _icon(data.get("icon")),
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
        if "icon" in data:
            if data["icon"] in (None, ""):
                raise DomainError("INVALID_ICON", "图标标识不能为空")
            patch["icon"] = _icon(data["icon"])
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

    def _geometry(self, x, y, rotation, ftype: dict, polygon: list[list[float]]) -> tuple:
        rotation_value = 0 if rotation is None else rotation
        if isinstance(rotation_value, bool) or not isinstance(rotation_value, int):
            raise DomainError("INVALID_GEOMETRY", "旋转角必须是整数")
        if not _furniture_fits(x, y, ftype["w"], ftype["h"], rotation_value, polygon):
            raise DomainError("FURNITURE_OUT_OF_ROOM", "家具超出房间范围", 400)
        return x, y, rotation_value % 360

    def create_furniture(self, data: dict) -> dict:
        room_id = data.get("roomId")
        room = self.repo.get_room(room_id) if isinstance(room_id, str) else None
        if room is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        type_id = data.get("typeId")
        furniture_type = self.repo.get_furniture_type(type_id) if isinstance(type_id, str) else None
        if furniture_type is None:
            raise DomainError("FURNITURE_TYPE_NOT_FOUND", "家具类型不存在", 404)
        device_id = data.get("deviceId")
        self._validate_binding(device_id, room_id)
        name = _name(data.get("name") or furniture_type["name"], "家具名称")
        if data.get("x") is None:
            # 未指定坐标时放到房间中心，避免默认 (0,0) 落在房间外。
            cx, cy = _centroid(room["polygon"])
            x = round(cx - furniture_type["w"] / 2, 1)
            y = round(cy - furniture_type["h"] / 2, 1)
        else:
            x, y = _number(data.get("x")), _number(data.get("y", 0))
        x, y, rotation = self._geometry(x, y, data.get("rotation", 0),
                                        furniture_type, room["polygon"])
        payload = {"roomId": room_id, "typeId": type_id, "name": name,
                   "x": x, "y": y, "rotation": rotation, "deviceId": device_id}
        return self.repo.add_furniture(payload)

    def update_furniture(self, fid: str, data: dict) -> dict:
        current = self.repo.get_furniture(fid)
        if current is None:
            raise DomainError("FURNITURE_NOT_FOUND", "家具不存在", 404)
        room_id = data.get("roomId", current["roomId"])
        room = self.repo.get_room(room_id) if isinstance(room_id, str) else None
        if room is None:
            raise DomainError("ROOM_NOT_FOUND", "房间不存在", 404)
        device_id = data.get("deviceId", current["deviceId"])
        self._validate_binding(device_id, room_id, exclude_fid=fid)
        furniture_type = self.repo.get_furniture_type(current["typeId"])
        if furniture_type is None:
            raise DomainError("FURNITURE_TYPE_NOT_FOUND", "家具类型不存在", 404)
        x = _number(data["x"]) if data.get("x") is not None else current["x"]
        y = _number(data["y"]) if data.get("y") is not None else current["y"]
        rotation = data["rotation"] if data.get("rotation") is not None else current["rotation"]
        if data.get("free"):
            # 3D 沙盘自由拖拽：跳过"必须落在房间多边形内"的校验，只校验旋转角合法性
            rotation_value = 0 if rotation is None else rotation
            if isinstance(rotation_value, bool) or not isinstance(rotation_value, int):
                raise DomainError("INVALID_GEOMETRY", "旋转角必须是整数")
            rotation = rotation_value % 360
        else:
            x, y, rotation = self._geometry(x, y, rotation, furniture_type, room["polygon"])
        patch = dict(data)
        patch.pop("free", None)
        patch.update({"x": x, "y": y, "rotation": rotation, "roomId": room_id})
        if "name" in data:
            patch["name"] = _name(data["name"], "家具名称")
        furniture = self.repo.update_furniture(fid, patch)
        if furniture is None:
            raise DomainError("FURNITURE_NOT_FOUND", "家具不存在", 404)
        return furniture

    def delete_furniture(self, fid: str) -> dict:
        if not self.repo.delete_furniture(fid):
            raise DomainError("FURNITURE_NOT_FOUND", "家具不存在", 404)
        return {"furnitureId": fid}
