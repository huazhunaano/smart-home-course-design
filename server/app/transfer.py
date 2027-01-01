# -*- coding: utf-8 -*-
"""数据导入导出：JSON 全量快照与固定表头 CSV。

校验全部完成后再交给 Repository 单事务写入，保证“全有或全无”。
"""
from __future__ import annotations

import csv
import io
import re

from . import catalog
from .errors import DomainError
from .inventory import (_furniture_fits, _number, _polygons_overlap, _polygon,
                        _walls)

ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")
TYPE_SIZE_MIN, TYPE_SIZE_MAX = 10, 600

FURNITURE_HEADERS = ["id", "roomId", "typeId", "name", "x", "y", "rotation", "deviceId"]
DEVICE_HEADERS = ["id", "roomId", "name", "type", "driver"]


def _err(errors: list, row: int, field: str, message: str) -> None:
    errors.append({"row": row, "field": field, "message": message})


def _raise(errors: list) -> None:
    if errors:
        raise DomainError("IMPORT_INVALID", "导入校验失败，数据库未修改", 400, details=errors)


def validate_snapshot(repo, data: dict) -> dict:
    if not isinstance(data, dict):
        raise DomainError("IMPORT_INVALID", "导入内容必须是 JSON 对象", 400)
    errors: list = []
    floors_in = data.get("floors") or []
    rooms_in = data.get("rooms") or []
    openings_in = data.get("openings") or []
    types_in = data.get("furnitureTypes") or []
    devices_in = data.get("devices") or []
    furniture_in = data.get("furniture") or []
    if not any([floors_in, rooms_in, openings_in, types_in, devices_in, furniture_in]):
        raise DomainError("IMPORT_INVALID", "导入内容为空", 400)

    floors_out: list[dict] = []
    floor_ids = {f["id"] for f in repo.list_floors()}
    for idx, item in enumerate(floors_in, start=1):
        row = item.get("_row", idx) if isinstance(item, dict) else idx
        if not isinstance(item, dict):
            _err(errors, row, "-", "楼层条目必须是对象")
            continue
        fid = item.get("id")
        name = item.get("name")
        if not isinstance(fid, str) or not re.match(r"^F[0-9]{1,3}$", fid):
            _err(errors, row, "id", "楼层 ID 应为 F1、F2 这类格式")
            continue
        if fid in {f["id"] for f in floors_out}:
            _err(errors, row, "id", f"楼层 ID 重复：{fid}")
            continue
        if not isinstance(name, str) or not name.strip():
            _err(errors, row, "name", "楼层名称不能为空")
            continue
        try:
            elevation = _number(item.get("elevation", 0))
        except DomainError as exc:
            _err(errors, row, "elevation", exc.message)
            continue
        floor_ids.add(fid)
        floors_out.append({"id": fid, "name": name.strip(),
                           "sort": int(item.get("sort") or len(floors_out) + 1),
                           "elevation": elevation})

    rooms_out: list[dict] = []
    incoming_room_ids = {item.get("id") for item in rooms_in if isinstance(item, dict)}
    existing_rooms = [r for r in repo.list_rooms() if r["id"] not in incoming_room_ids]
    room_polygons = {r["id"]: r["polygon"] for r in existing_rooms}
    room_floors = {r["id"]: (r.get("floorId") or "F1") for r in existing_rooms}
    room_ids: set = set()
    for idx, item in enumerate(rooms_in, start=1):
        row = item.get("_row", idx) if isinstance(item, dict) else idx
        if not isinstance(item, dict):
            _err(errors, row, "-", "房间条目必须是对象")
            continue
        rid = item.get("id")
        name = item.get("name")
        if not isinstance(rid, str) or not ID_RE.match(rid):
            _err(errors, row, "id", "房间 ID 不合法")
            continue
        if rid in room_ids:
            _err(errors, row, "id", f"房间 ID 重复：{rid}")
            continue
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 40:
            _err(errors, row, "name", "房间名称需为 1–40 个字符")
            continue
        try:
            polygon = _polygon(item.get("polygon"))
            walls = _walls(item.get("walls"), polygon)
        except DomainError as exc:
            _err(errors, row, "polygon", exc.message)
            continue
        floor_id = item.get("floorId") or "F1"
        if floor_id not in floor_ids:
            _err(errors, row, "floorId", f"楼层不存在：{floor_id}")
            continue
        overlapping = next((other for other, poly in room_polygons.items()
                            if other != rid and room_floors.get(other, "F1") == floor_id
                            and _polygons_overlap(polygon, poly)), None)
        if overlapping:
            _err(errors, row, "polygon", f"房间范围与 {overlapping} 重叠")
            continue
        room_ids.add(rid)
        room_polygons[rid] = polygon
        room_floors[rid] = floor_id
        rooms_out.append({"id": rid, "name": name.strip(), "polygon": polygon,
                          "walls": walls, "sort": int(item.get("sort") or len(room_polygons)),
                          "floorId": floor_id})

    openings_out: list[dict] = []
    opening_ids: set = set()
    for idx, item in enumerate(openings_in, start=1):
        row = item.get("_row", idx) if isinstance(item, dict) else idx
        if not isinstance(item, dict):
            _err(errors, row, "-", "门窗条目必须是对象")
            continue
        oid = item.get("id")
        room_id = item.get("roomId")
        kind = item.get("kind")
        if not isinstance(oid, str) or not ID_RE.match(oid):
            _err(errors, row, "id", "门窗 ID 不合法")
            continue
        if oid in opening_ids:
            _err(errors, row, "id", f"门窗 ID 重复：{oid}")
            continue
        if room_id not in room_polygons:
            _err(errors, row, "roomId", f"房间不存在：{room_id}")
            continue
        if kind not in ("door", "window"):
            _err(errors, row, "kind", "门窗类型只能是 door 或 window")
            continue
        try:
            x1, y1 = _number(item.get("x1")), _number(item.get("y1"))
            x2, y2 = _number(item.get("x2")), _number(item.get("y2"))
        except DomainError as exc:
            _err(errors, row, "geometry", exc.message)
            continue
        if not (0 <= x1 <= 1200 and 0 <= x2 <= 1200 and 0 <= y1 <= 800 and 0 <= y2 <= 800):
            _err(errors, row, "geometry", "门窗坐标超出画布范围")
            continue
        if ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5 < 10:
            _err(errors, row, "geometry", "门窗宽度过小")
            continue
        swing = item.get("swing", 1)
        if swing not in (-1, 1):
            _err(errors, row, "swing", "swing 只能是 1 或 -1")
            continue
        opening_ids.add(oid)
        openings_out.append({"id": oid, "roomId": room_id, "kind": kind,
                             "x1": x1, "y1": y1, "x2": x2, "y2": y2, "swing": swing})

    types_out: list[dict] = []
    type_map = {t["id"]: t for t in repo.furniture_types()}
    for idx, item in enumerate(types_in, start=1):
        row = item.get("_row", idx) if isinstance(item, dict) else idx
        if not isinstance(item, dict):
            _err(errors, row, "-", "家具类型条目必须是对象")
            continue
        tid = item.get("id")
        name = item.get("name")
        if not isinstance(tid, str) or not ID_RE.match(tid):
            _err(errors, row, "id", "家具类型 ID 不合法")
            continue
        if not isinstance(name, str) or not name.strip():
            _err(errors, row, "name", "家具类型名称不能为空")
            continue
        try:
            w, h = int(item.get("w")), int(item.get("h"))
        except (TypeError, ValueError):
            _err(errors, row, "w/h", "宽度与深度必须是整数")
            continue
        if not (TYPE_SIZE_MIN <= w <= TYPE_SIZE_MAX and TYPE_SIZE_MIN <= h <= TYPE_SIZE_MAX):
            _err(errors, row, "w/h", f"宽度与深度需在 {TYPE_SIZE_MIN}–{TYPE_SIZE_MAX}")
            continue
        icon = item.get("icon")
        if icon is None or icon == "":
            icon = type_map.get(tid, {}).get("icon") or "generic"
        if not isinstance(icon, str) or not re.match(r"^[a-z0-9_-]{1,24}$", icon):
            _err(errors, row, "icon", "图标标识只能包含小写字母、数字、下划线和连字符")
            continue
        type_map[tid] = {"id": tid, "name": name.strip(), "w": w, "h": h, "icon": icon}
        types_out.append(type_map[tid])

    device_map = {d["id"]: d for d in repo.list_devices()}
    devices_out: list[dict] = []
    device_ids: set = set()
    for idx, item in enumerate(devices_in, start=1):
        row = item.get("_row", idx) if isinstance(item, dict) else idx
        if not isinstance(item, dict):
            _err(errors, row, "-", "设备条目必须是对象")
            continue
        did = item.get("id")
        room_id = item.get("roomId")
        typ = item.get("type")
        name = item.get("name")
        if not isinstance(did, str) or not ID_RE.match(did):
            _err(errors, row, "id", "设备 ID 不合法")
            continue
        if did in device_ids:
            _err(errors, row, "id", f"设备 ID 重复：{did}")
            continue
        if typ not in catalog.TYPE_CAPS:
            _err(errors, row, "type", f"未知设备类型：{typ}")
            continue
        if room_id not in room_polygons:
            _err(errors, row, "roomId", f"房间不存在：{room_id}")
            continue
        if not isinstance(name, str) or not name.strip():
            _err(errors, row, "name", "设备名称不能为空")
            continue
        state = item.get("state") if isinstance(item.get("state"), dict) else None
        device_ids.add(did)
        device_map[did] = {"id": did, "roomId": room_id}
        px = item.get("x")
        py = item.get("y")
        px = float(px) if isinstance(px, (int, float)) and not isinstance(px, bool) else None
        py = float(py) if isinstance(py, (int, float)) and not isinstance(py, bool) else None
        pr = item.get("rotation")
        pr = float(pr) if isinstance(pr, (int, float)) and not isinstance(pr, bool) else 0
        devices_out.append({
            "id": did, "roomId": room_id, "name": name.strip(), "type": typ,
            "driver": item.get("driver") or "sim", "state": state,
            "version": int(item.get("version") or 1), "updatedAt": item.get("updatedAt"),
            "x": px, "y": py, "rotation": pr,
        })

    bound = {f["id"]: f.get("deviceId") for f in repo.list_furniture()}
    binding = {d: fid for fid, d in bound.items() if d}
    furniture_out: list[dict] = []
    for idx, item in enumerate(furniture_in, start=1):
        row = item.get("_row", idx) if isinstance(item, dict) else idx
        if not isinstance(item, dict):
            _err(errors, row, "-", "家具条目必须是对象")
            continue
        fid = item.get("id")
        room_id = item.get("roomId")
        type_id = item.get("typeId")
        name = item.get("name")
        if not isinstance(fid, str) or not ID_RE.match(fid):
            _err(errors, row, "id", "家具 ID 不合法")
            continue
        if room_id not in room_polygons:
            _err(errors, row, "roomId", f"房间不存在：{room_id}")
            continue
        if type_id not in type_map:
            _err(errors, row, "typeId", f"家具类型不存在：{type_id}")
            continue
        if not isinstance(name, str) or not name.strip():
            _err(errors, row, "name", "家具名称不能为空")
            continue
        try:
            x, y = _number(item.get("x")), _number(item.get("y"))
            rotation = item.get("rotation", 0)
            if isinstance(rotation, bool) or not isinstance(rotation, int):
                raise DomainError("INVALID_GEOMETRY", "旋转角必须是整数")
        except DomainError as exc:
            _err(errors, row, "geometry", exc.message)
            continue
        ftype = type_map[type_id]
        if not _furniture_fits(x, y, ftype["w"], ftype["h"], rotation,
                               room_polygons[room_id]):
            _err(errors, row, "geometry", "家具超出房间范围")
            continue
        device_id = item.get("deviceId") or None
        if device_id:
            device = device_map.get(device_id)
            if device is None:
                _err(errors, row, "deviceId", f"设备不存在：{device_id}")
                continue
            if device["roomId"] != room_id:
                _err(errors, row, "deviceId", "设备与家具不在同一房间")
                continue
            owner = binding.get(device_id)
            if owner and owner != fid:
                _err(errors, row, "deviceId", f"设备已绑定其他家具：{owner}")
                continue
            binding[device_id] = fid
        furniture_out.append({
            "id": fid, "roomId": room_id, "typeId": type_id, "name": name.strip(),
            "x": x, "y": y, "rotation": rotation % 360, "deviceId": device_id,
        })

    _raise(errors)
    return {"floors": floors_out, "rooms": rooms_out, "openings": openings_out,
            "furnitureTypes": types_out, "devices": devices_out, "furniture": furniture_out}


def import_payload(repo, data: dict, include_state: bool = True) -> dict:
    sanitized = validate_snapshot(repo, data)
    return repo.import_snapshot(sanitized, include_state=include_state)


def _csv_text(rows: list[dict], headers: list[str]) -> str:
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=headers, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({key: ("" if row.get(key) is None else row.get(key)) for key in headers})
    return "\ufeff" + buf.getvalue()


def export_csv(repo, kind: str) -> str:
    if kind == "furniture":
        return _csv_text(repo.list_furniture(), FURNITURE_HEADERS)
    if kind == "devices":
        return _csv_text(repo.list_devices(), DEVICE_HEADERS)
    raise DomainError("EXPORT_KIND_INVALID", "仅支持 furniture/devices", 400)


def parse_csv(kind: str, content: str) -> dict:
    if kind == "furniture":
        headers = FURNITURE_HEADERS
    elif kind == "devices":
        headers = DEVICE_HEADERS
    else:
        raise DomainError("IMPORT_KIND_INVALID", "仅支持 furniture/devices", 400)
    if not isinstance(content, str) or not content.strip():
        raise DomainError("IMPORT_INVALID", "CSV 内容为空", 400)
    reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")))
    missing = [h for h in headers if h not in (reader.fieldnames or [])]
    if missing:
        raise DomainError("IMPORT_INVALID", f"CSV 缺少表头：{', '.join(missing)}", 400,
                          details=[{"row": 1, "field": "header", "message": "表头不匹配"}])
    rows: list[dict] = []
    for raw in reader:
        item = {key: (raw.get(key) or "").strip() for key in headers}
        item["_row"] = reader.line_num
        if kind == "furniture":
            try:
                item["x"] = float(item["x"])
                item["y"] = float(item["y"])
                item["rotation"] = int(item["rotation"] or 0)
            except ValueError:
                raise DomainError("IMPORT_INVALID", f"第 {reader.line_num} 行坐标或旋转角不是数字",
                                  400, details=[{"row": reader.line_num, "field": "geometry",
                                                 "message": "坐标/旋转角必须是数字"}])
            item["deviceId"] = item.get("deviceId") or None
        rows.append(item)
    return {"furniture": rows} if kind == "furniture" else {"devices": rows}
