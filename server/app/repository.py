# -*- coding: utf-8 -*-
"""SQLite 数据层：Repository 接口实现（仅此文件出现 SQL）。"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from shapely.geometry import Polygon as ShapePolygon

from . import auth, catalog
from .config import DEFAULT_CONFIG, load_config


class VersionConflict(Exception):
    pass


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


SCHEMA = """
CREATE TABLE IF NOT EXISTS floors (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 1,
  elevation REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, polygon TEXT NOT NULL,
  walls TEXT, sort INTEGER NOT NULL, parent_id TEXT,
  floor_id TEXT NOT NULL DEFAULT 'F1'
);
CREATE TABLE IF NOT EXISTS openings (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, kind TEXT NOT NULL,
  x1 REAL NOT NULL, y1 REAL NOT NULL, x2 REAL NOT NULL, y2 REAL NOT NULL,
  swing INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_openings_room ON openings(room_id);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
  capabilities TEXT NOT NULL, driver TEXT NOT NULL DEFAULT 'sim',
  pos_x REAL, pos_y REAL, pos_rot REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS device_states (
  device_id TEXT PRIMARY KEY, state TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS state_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL,
  state TEXT NOT NULL, source TEXT NOT NULL, ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_state_logs_device_ts ON state_logs(device_id, ts);
CREATE TABLE IF NOT EXISTS env_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL,
  temperature REAL NOT NULL, humidity REAL NOT NULL, ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_env_room_ts ON env_samples(room_id, ts);
CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS furniture_types (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL,
  icon TEXT NOT NULL DEFAULT 'generic'
);
CREATE TABLE IF NOT EXISTS furniture (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, type_id TEXT NOT NULL, name TEXT NOT NULL,
  x REAL NOT NULL, y REAL NOT NULL, rotation INTEGER NOT NULL DEFAULT 0, device_id TEXT
);
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS config_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, actor TEXT NOT NULL,
  key TEXT NOT NULL, old_value TEXT, new_value TEXT
);
CREATE TABLE IF NOT EXISTS climate_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, device_id TEXT NOT NULL,
  room_id TEXT NOT NULL, current_temp REAL NOT NULL, target_temp REAL NOT NULL,
  action TEXT NOT NULL, reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_climate_device_ts ON climate_decisions(device_id, ts);
CREATE TABLE IF NOT EXISTS automation_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, device_id TEXT NOT NULL,
  room_id TEXT NOT NULL, rule TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_ts ON automation_decisions(id DESC);
CREATE TABLE IF NOT EXISTS maintenance_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL,
  actor TEXT NOT NULL, actor_role TEXT NOT NULL DEFAULT 'user',
  action TEXT NOT NULL, target_type TEXT NOT NULL,
  target_id TEXT, target_name TEXT, room_id TEXT,
  detail TEXT, result TEXT NOT NULL DEFAULT 'ok'
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs(id DESC);
CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY, password_hash TEXT NOT NULL,
  display_name TEXT, created_at TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  token_version INTEGER NOT NULL DEFAULT 1
);
"""

FURNITURE_SEED = [
    ("f1", "R2", "sofa", "客厅沙发", 500, 60, 0, None),
    ("f2", "R2", "tv_cabinet", "电视柜", 560, 380, 0, "tv.living"),
    ("f3", "R5", "bed_double", "主卧双人床", 120, 220, 0, None),
    ("f4", "R5", "wardrobe", "主卧衣柜", 180, 160, 0, None),
    ("f5", "R5", "nightstand", "主卧床头柜", 40, 180, 0, "light.master"),
    ("f6", "R6", "bed_single", "次卧床", 80, 480, 90, None),
    ("f7", "R7", "bed_single", "老人床", 480, 600, 90, "light.elder"),
    ("f8", "R3", "dining_table", "餐桌", 950, 60, 0, None),
    ("f9", "R4", "desk", "厨房操作台", 980, 330, 0, "ricecooker.kitchen"),
    ("f10", "R8", "desk", "洗手台", 430, 440, 0, None),
]


class Repository:
    def __init__(self, db_path: str):
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.executescript(SCHEMA)
            self._migrate()
            self._seed_floors()
            self._seed()
            self._seed_floor_two()
            self._seed_openings()
            self._seed_users()
            self._restore_orphan_carves()
            self._backfill_env()
            self._maintain_logs()

    def _backfill_env(self) -> None:
        """演示数据补齐：每个房间至少 8 条环境采样，便于展示历史曲线。"""
        rooms = [r["id"] for r in self._conn.execute("SELECT id FROM rooms").fetchall()]
        counts = {r["room_id"]: r["n"] for r in self._conn.execute(
            "SELECT room_id, COUNT(*) AS n FROM env_samples GROUP BY room_id").fetchall()}
        now = datetime.now(timezone.utc).astimezone()
        changed = False
        for idx, room_id in enumerate(rooms):
            need = 8 - counts.get(room_id, 0)
            if need <= 0:
                continue
            latest = self._conn.execute(
                "SELECT temperature, humidity FROM env_samples WHERE room_id = ? "
                "ORDER BY ts DESC, id DESC LIMIT 1", (room_id,)).fetchone()
            base_t = latest["temperature"] if latest else 26.0
            base_h = latest["humidity"] if latest else 55.0
            for k in range(need, 0, -1):
                ts = (now - timedelta(minutes=10 * k)).isoformat(timespec="seconds")
                temp = round(base_t + ((k * 5 + idx * 3) % 7 - 3) * 0.2, 1)
                hum = round(base_h + ((k * 5 + idx * 2) % 9 - 4) * 0.8, 1)
                self._conn.execute(
                    "INSERT INTO env_samples(room_id,temperature,humidity,ts) VALUES (?,?,?,?)",
                    (room_id, temp, hum, ts))
                changed = True
        if changed:
            self._conn.commit()

    # ---------- 内部 ----------
    def _migrate(self) -> None:
        """兼容旧库：rooms 表补充 walls 列；旧数据读取时按多边形补齐。"""
        columns = {r["name"] for r in self._conn.execute("PRAGMA table_info(rooms)")}
        if "walls" not in columns:
            self._conn.execute("ALTER TABLE rooms ADD COLUMN walls TEXT")
        if "parent_id" not in columns:
            self._conn.execute("ALTER TABLE rooms ADD COLUMN parent_id TEXT")
        if "floor_id" not in columns:
            self._conn.execute("ALTER TABLE rooms ADD COLUMN floor_id TEXT NOT NULL DEFAULT 'F1'")
        self._conn.execute("UPDATE rooms SET floor_id = 'F1' WHERE floor_id IS NULL OR floor_id = ''")
        user_columns = {r["name"] for r in self._conn.execute("PRAGMA table_info(users)")}
        if "role" not in user_columns:
            self._conn.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'")
        if "token_version" not in user_columns:
            self._conn.execute(
                "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1")
        self._conn.execute("UPDATE users SET role = 'admin' WHERE username = ?", (auth.DEFAULT_USERNAME,))
        type_columns = {r["name"] for r in self._conn.execute(
            "PRAGMA table_info(furniture_types)")}
        if "icon" not in type_columns:
            self._conn.execute(
                "ALTER TABLE furniture_types ADD COLUMN icon TEXT NOT NULL DEFAULT 'generic'")
        # 旧库补齐内置类型的示意图标识（id 即图标 key），其余回退 generic。
        builtin = tuple(k for k in catalog.FURNITURE_ICONS if k != "generic")
        marks = ",".join("?" for _ in builtin)
        self._conn.execute(
            f"UPDATE furniture_types SET icon = id WHERE (icon IS NULL OR icon = '' "
            f"OR icon = 'generic') AND id IN ({marks})", builtin)
        device_columns = {r["name"] for r in self._conn.execute("PRAGMA table_info(devices)")}
        if "pos_x" not in device_columns:
            self._conn.execute("ALTER TABLE devices ADD COLUMN pos_x REAL")
        if "pos_y" not in device_columns:
            self._conn.execute("ALTER TABLE devices ADD COLUMN pos_y REAL")
        if "pos_rot" not in device_columns:
            self._conn.execute("ALTER TABLE devices ADD COLUMN pos_rot REAL NOT NULL DEFAULT 0")
        # 窗帘设备已下线：清理旧库中遗留的窗帘设备及其状态/历史，并解除家具绑定
        curtain_ids = [r["id"] for r in self._conn.execute(
            "SELECT id FROM devices WHERE type = 'curtain'").fetchall()]
        if curtain_ids:
            marks = ",".join("?" for _ in curtain_ids)
            self._conn.execute(
                f"UPDATE furniture SET device_id = NULL WHERE device_id IN ({marks})", curtain_ids)
            self._conn.execute(
                f"DELETE FROM device_states WHERE device_id IN ({marks})", curtain_ids)
            self._conn.execute(
                f"DELETE FROM state_logs WHERE device_id IN ({marks})", curtain_ids)
            self._conn.execute(
                f"DELETE FROM devices WHERE id IN ({marks})", curtain_ids)
        self._conn.commit()

    def _seed_floors(self) -> None:
        changed = False
        for fid, name, sort, elevation in (("F1", "一层", 1, 0.0), ("F2", "二层", 2, 3.0)):
            if self._conn.execute("SELECT 1 FROM floors WHERE id = ?", (fid,)).fetchone() is None:
                self._conn.execute(
                    "INSERT INTO floors(id,name,sort,elevation) VALUES (?,?,?,?)",
                    (fid, name, sort, elevation))
                changed = True
        if changed:
            self._conn.commit()

    def _seed_floor_two(self) -> None:
        """为旧数据库与新建库补齐二层房间、设备、家具；已有二层房间时保持不动。"""
        exists = self._conn.execute(
            "SELECT COUNT(*) AS n FROM rooms WHERE floor_id = 'F2'").fetchone()["n"]
        if exists:
            return
        for rid, name, polygon, sort in catalog.SECOND_FLOOR_ROOMS:
            self._conn.execute(
                "INSERT OR IGNORE INTO rooms(id,name,polygon,walls,sort,floor_id) "
                "VALUES (?,?,?,?,?,?)",
                (rid, name, json.dumps(polygon),
                 json.dumps(catalog.walls_from_polygon(polygon)), sort, "F2"))
        ts = now_iso()
        for did, room, name, typ in catalog.SECOND_FLOOR_DEVICES:
            if self._conn.execute("SELECT 1 FROM devices WHERE id = ?", (did,)).fetchone():
                continue
            caps = catalog.TYPE_CAPS[typ]
            self._conn.execute(
                "INSERT INTO devices(id,room_id,name,type,capabilities,driver) VALUES (?,?,?,?,?,?)",
                (did, room, name, typ, json.dumps(caps, ensure_ascii=False), "sim"))
            state = json.loads(json.dumps(catalog.INITIAL_STATE[typ]))
            self._conn.execute("INSERT INTO device_states VALUES (?,?,?,?)",
                               (did, json.dumps(state, ensure_ascii=False), 1, ts))
            self._conn.execute("INSERT INTO state_logs(device_id,state,source,ts) VALUES (?,?,?,?)",
                               (did, json.dumps(state, ensure_ascii=False), "seed", ts))
        for row in catalog.SECOND_FLOOR_FURNITURE:
            self._conn.execute("INSERT OR IGNORE INTO furniture VALUES (?,?,?,?,?,?,?,?)", row)
        for room_id, temp, hum in (("R10", 26.5, 54.0), ("R11", 26.0, 53.0)):
            self._conn.execute(
                "INSERT INTO env_samples(room_id,temperature,humidity,ts) VALUES (?,?,?,?)",
                (room_id, temp, hum, ts))
        self._conn.commit()

    def _seed_openings(self) -> None:
        room_ids = {r["id"] for r in self._conn.execute("SELECT id FROM rooms").fetchall()}
        for oid, room_id, kind, x1, y1, x2, y2, swing in (
                list(catalog.OPENINGS_SEED) + list(catalog.OPENINGS_F2)):
            if room_id not in room_ids:
                continue
            self._conn.execute(
                "INSERT OR IGNORE INTO openings(id,room_id,kind,x1,y1,x2,y2,swing) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (oid, room_id, kind, x1, y1, x2, y2, swing))
        self._conn.commit()

    def _seed(self) -> None:
        cur = self._conn.execute("SELECT COUNT(*) AS n FROM rooms")
        if cur.fetchone()["n"]:
            return
        for rid, name, polygon, sort in catalog.ROOMS:
            self._conn.execute(
                "INSERT INTO rooms(id,name,polygon,walls,sort,floor_id) VALUES (?,?,?,?,?,?)",
                (rid, name, json.dumps(polygon),
                 json.dumps(catalog.walls_from_polygon(polygon)), sort, "F1"))
        for fid, fname, w, h in catalog.FURNITURE_TYPES:
            self._conn.execute(
                "INSERT INTO furniture_types(id,name,w,h,icon) VALUES (?,?,?,?,?)",
                (fid, fname, w, h, fid if fid in catalog.FURNITURE_ICONS else "generic"))
        ts = now_iso()
        for did, room, name, typ in catalog.DEVICES:
            caps = catalog.TYPE_CAPS[typ]
            self._conn.execute(
                "INSERT INTO devices(id,room_id,name,type,capabilities,driver) VALUES (?,?,?,?,?,?)",
                (did, room, name, typ, json.dumps(caps, ensure_ascii=False), "sim"))
            state = json.loads(json.dumps(catalog.INITIAL_STATE[typ]))
            self._conn.execute("INSERT INTO device_states VALUES (?,?,?,?)",
                               (did, json.dumps(state, ensure_ascii=False), 1, ts))
            self._conn.execute("INSERT INTO state_logs(device_id,state,source,ts) VALUES (?,?,?,?)",
                               (did, json.dumps(state, ensure_ascii=False), "seed", ts))
        for sid, sname, enabled in catalog.SCENES:
            self._conn.execute("INSERT INTO scenes VALUES (?,?,?)", (sid, sname, enabled))
        for row in FURNITURE_SEED:
            self._conn.execute("INSERT INTO furniture VALUES (?,?,?,?,?,?,?,?)", row)
        for room_id, temp, hum in [("R2", 28.0, 58.0), ("R5", 27.0, 55.0), ("R7", 27.5, 56.0)]:
            self._conn.execute("INSERT INTO env_samples(room_id,temperature,humidity,ts) VALUES (?,?,?,?)",
                               (room_id, temp, hum, ts))
        self._conn.commit()

    def _seed_users(self) -> None:
        """补齐演示账号；已有同名账号时保持不动，避免旧库缺少普通用户账号。"""
        changed = False
        if self.get_user(auth.DEFAULT_USERNAME) is None:
            self._conn.execute(
                "INSERT INTO users(username,password_hash,display_name,created_at,role) "
                "VALUES (?,?,?,?,?)",
                (auth.DEFAULT_USERNAME, auth.hash_password(auth.DEFAULT_PASSWORD),
                 "管理员", now_iso(), "admin"))
            changed = True
        if self.get_user(auth.DEFAULT_MEMBER_USERNAME) is None:
            self._conn.execute(
                "INSERT INTO users(username,password_hash,display_name,created_at,role) "
                "VALUES (?,?,?,?,?)",
                (auth.DEFAULT_MEMBER_USERNAME, auth.hash_password(auth.DEFAULT_PASSWORD),
                 "普通用户", now_iso(), "user"))
            changed = True
        if changed:
            self._conn.commit()

    def _restore_orphan_carves(self) -> None:
        """旧版本扣出的子房间没有 parent_id；若子房间已删除，种子房间会留下缺口。

        仅修复 R1–R9 这类内置房间：当前面积小于初始面积、轮廓完全落在初始房间内、
        且没有其他房间占据缺口时，恢复为初始矩形，避免旧数据永久留下凹口。
        """
        other_rows = self._conn.execute("SELECT id, polygon, floor_id FROM rooms").fetchall()
        others = []
        for row in other_rows:
            try:
                others.append((row["id"], ShapePolygon(json.loads(row["polygon"])),
                               row["floor_id"] or "F1"))
            except (TypeError, ValueError):
                continue
        changed = False
        for rid, name, seed_polygon, _sort in catalog.ROOMS:
            row = self._conn.execute("SELECT polygon FROM rooms WHERE id = ?", (rid,)).fetchone()
            if row is None:
                continue
            try:
                current = json.loads(row["polygon"])
            except (TypeError, ValueError):
                continue
            if current == seed_polygon:
                continue
            try:
                current_shape = ShapePolygon(current)
                seed_shape = ShapePolygon(seed_polygon)
            except (TypeError, ValueError):
                continue
            if not current_shape.is_valid:
                continue
            if current_shape.area >= seed_shape.area - 1:
                continue
            if not seed_shape.covers(current_shape):
                continue
            occupied = any(
                oid != rid and (floor_id or "F1") == "F1"
                and seed_shape.intersection(shape).area > 1
                for oid, shape, floor_id in others
            )
            if occupied:
                continue
            self._conn.execute(
                "UPDATE rooms SET polygon=?, walls=? WHERE id=?",
                (json.dumps(seed_polygon),
                 json.dumps(catalog.walls_from_polygon(seed_polygon)), rid))
            self._conn.execute(
                "INSERT INTO maintenance_logs(ts,action,detail) VALUES (?,?,?)",
                (now_iso(), "restore_orphan_carve", f"{rid} {name}"))
            changed = True
        if changed:
            self._conn.commit()

    @contextmanager
    def transaction(self):
        with self._lock:
            try:
                yield self._conn
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    # ---------- 房间 ----------
    @staticmethod
    def _room_row(r: sqlite3.Row) -> dict:
        polygon = json.loads(r["polygon"])
        walls = json.loads(r["walls"]) if r["walls"] else catalog.walls_from_polygon(polygon)
        return {"id": r["id"], "name": r["name"], "polygon": polygon,
                "walls": walls, "sort": r["sort"], "parentId": r["parent_id"],
                "floorId": r["floor_id"] or "F1"}

    def list_rooms(self, floor_id: str | None = None) -> list[dict]:
        with self._lock:
            if floor_id:
                rows = self._conn.execute(
                    "SELECT * FROM rooms WHERE floor_id = ? ORDER BY sort, id", (floor_id,)).fetchall()
            else:
                rows = self._conn.execute("SELECT * FROM rooms ORDER BY sort, id").fetchall()
        return [self._room_row(r) for r in rows]

    def get_room(self, room_id: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
        return self._room_row(r) if r else None

    def room_name_exists(self, name: str, exclude_id: str | None = None) -> bool:
        with self._lock:
            if exclude_id:
                r = self._conn.execute("SELECT 1 FROM rooms WHERE name = ? AND id <> ?",
                                       (name, exclude_id)).fetchone()
            else:
                r = self._conn.execute("SELECT 1 FROM rooms WHERE name = ?", (name,)).fetchone()
        return r is not None

    def next_room_id(self) -> str:
        with self._lock:
            rows = self._conn.execute("SELECT id FROM rooms").fetchall()
        used = {r["id"] for r in rows}
        nums = [int(rid[1:]) for rid in used if rid.startswith("R") and rid[1:].isdigit()]
        n = max(nums, default=0) + 1
        while f"R{n}" in used:
            n += 1
        return f"R{n}"

    def next_room_sort(self) -> int:
        with self._lock:
            r = self._conn.execute("SELECT MAX(sort) AS s FROM rooms").fetchone()
        return int(r["s"] or 0) + 1

    def room_usage(self, room_id: str) -> dict:
        with self._lock:
            d = self._conn.execute("SELECT COUNT(*) AS n FROM devices WHERE room_id = ?",
                                   (room_id,)).fetchone()["n"]
            f = self._conn.execute("SELECT COUNT(*) AS n FROM furniture WHERE room_id = ?",
                                   (room_id,)).fetchone()["n"]
        return {"devices": d, "furniture": f}

    def create_room(self, room: dict) -> dict:
        with self.transaction() as c:
            c.execute(
                "INSERT INTO rooms(id,name,polygon,walls,sort,parent_id,floor_id) "
                "VALUES (?,?,?,?,?,?,?)",
                (room["id"], room["name"], json.dumps(room["polygon"]),
                 json.dumps(room["walls"]), room["sort"], room.get("parentId"),
                 room.get("floorId") or "F1"))
        return self.get_room(room["id"])  # type: ignore[return-value]

    def update_room(self, room_id: str, patch: dict) -> dict | None:
        allowed = {"name": "name", "polygon": "polygon", "walls": "walls", "sort": "sort",
                   "floorId": "floor_id"}
        sets, args = [], []
        for key, col in allowed.items():
            if key not in patch:
                continue
            value = patch[key]
            if key in ("polygon", "walls"):
                value = json.dumps(value)
            sets.append(f"{col}=?")
            args.append(value)
        with self.transaction() as c:
            if sets:
                cur = c.execute(f"UPDATE rooms SET {','.join(sets)} WHERE id=?", (*args, room_id))
                if cur.rowcount == 0:
                    return None
            else:
                exists = c.execute("SELECT 1 FROM rooms WHERE id=?", (room_id,)).fetchone()
                if exists is None:
                    return None
        return self.get_room(room_id)

    def carve_room(self, room_id: str, patch: dict, child: dict) -> dict | None:
        """同一事务内更新父房间轮廓并新建子房间。"""
        with self.transaction() as c:
            cur = c.execute(
                "UPDATE rooms SET polygon=?, walls=? WHERE id=?",
                (json.dumps(patch["polygon"]), json.dumps(patch["walls"]), room_id))
            if cur.rowcount == 0:
                return None
            c.execute(
                "INSERT INTO rooms(id,name,polygon,walls,sort,parent_id,floor_id) "
                "VALUES (?,?,?,?,?,?,?)",
                (child["id"], child["name"], json.dumps(child["polygon"]),
                 json.dumps(child["walls"]), child["sort"], child.get("parentId"),
                 child.get("floorId") or "F1"))
        return self.get_room(room_id)

    def delete_room_merging(self, child_id: str, parent_id: str, patch: dict) -> None:
        """删除扣出的子房间，并把区域并回父房间。"""
        with self.transaction() as c:
            c.execute("UPDATE rooms SET polygon=?, walls=? WHERE id=?",
                      (json.dumps(patch["polygon"]), json.dumps(patch["walls"]), parent_id))
            c.execute("DELETE FROM rooms WHERE id=?", (child_id,))
            c.execute("DELETE FROM env_samples WHERE room_id=?", (child_id,))
            c.execute("DELETE FROM openings WHERE room_id=?", (child_id,))

    def delete_room(self, room_id: str) -> bool:
        with self.transaction() as c:
            cur = c.execute("DELETE FROM rooms WHERE id=?", (room_id,))
            if cur.rowcount:
                c.execute("DELETE FROM env_samples WHERE room_id=?", (room_id,))
                c.execute("DELETE FROM openings WHERE room_id=?", (room_id,))
        return cur.rowcount > 0

    # ---------- 楼层与门窗 ----------
    def list_floors(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM floors ORDER BY sort, id").fetchall()
            counts = {r["floor_id"]: r["n"] for r in self._conn.execute(
                "SELECT floor_id, COUNT(*) AS n FROM rooms GROUP BY floor_id").fetchall()}
        return [{"id": r["id"], "name": r["name"], "sort": r["sort"],
                 "elevation": r["elevation"], "roomCount": counts.get(r["id"], 0)}
                for r in rows]

    def get_floor(self, floor_id: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM floors WHERE id = ?", (floor_id,)).fetchone()
        return {"id": r["id"], "name": r["name"], "sort": r["sort"],
                "elevation": r["elevation"]} if r else None

    def floor_usage(self, floor_id: str) -> int:
        with self._lock:
            return self._conn.execute(
                "SELECT COUNT(*) AS n FROM rooms WHERE floor_id = ?", (floor_id,)).fetchone()["n"]

    def add_floor(self, item: dict) -> dict:
        with self.transaction() as c:
            c.execute("INSERT INTO floors(id,name,sort,elevation) VALUES (?,?,?,?)",
                      (item["id"], item["name"], item["sort"], item.get("elevation", 0)))
        return self.get_floor(item["id"])  # type: ignore[return-value]

    def update_floor(self, floor_id: str, patch: dict) -> dict | None:
        allowed = {"name": "name", "sort": "sort", "elevation": "elevation"}
        sets, args = [], []
        for key, col in allowed.items():
            if key in patch:
                sets.append(f"{col}=?")
                args.append(patch[key])
        with self.transaction() as c:
            if sets:
                cur = c.execute(f"UPDATE floors SET {','.join(sets)} WHERE id=?",
                                (*args, floor_id))
                if cur.rowcount == 0:
                    return None
            elif c.execute("SELECT 1 FROM floors WHERE id=?", (floor_id,)).fetchone() is None:
                return None
        return self.get_floor(floor_id)

    def delete_floor(self, floor_id: str) -> bool:
        with self.transaction() as c:
            cur = c.execute("DELETE FROM floors WHERE id=?", (floor_id,))
        return cur.rowcount > 0

    @staticmethod
    def _opening_row(r: sqlite3.Row) -> dict:
        return {"id": r["id"], "roomId": r["room_id"], "kind": r["kind"],
                "x1": r["x1"], "y1": r["y1"], "x2": r["x2"], "y2": r["y2"],
                "swing": r["swing"]}

    def list_openings(self, room_id: str | None = None) -> list[dict]:
        with self._lock:
            if room_id:
                rows = self._conn.execute(
                    "SELECT * FROM openings WHERE room_id = ? ORDER BY id", (room_id,)).fetchall()
            else:
                rows = self._conn.execute("SELECT * FROM openings ORDER BY id").fetchall()
        return [self._opening_row(r) for r in rows]

    def get_opening(self, opening_id: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM openings WHERE id = ?", (opening_id,)).fetchone()
        return self._opening_row(r) if r else None

    def add_opening(self, item: dict) -> dict:
        with self.transaction() as c:
            c.execute(
                "INSERT INTO openings(id,room_id,kind,x1,y1,x2,y2,swing) VALUES (?,?,?,?,?,?,?,?)",
                (item["id"], item["roomId"], item["kind"], item["x1"], item["y1"],
                 item["x2"], item["y2"], item.get("swing", 1)))
        return self.get_opening(item["id"])  # type: ignore[return-value]

    def update_opening(self, opening_id: str, patch: dict) -> dict | None:
        allowed = {"roomId": "room_id", "kind": "kind", "x1": "x1", "y1": "y1",
                   "x2": "x2", "y2": "y2", "swing": "swing"}
        sets, args = [], []
        for key, col in allowed.items():
            if key in patch:
                sets.append(f"{col}=?")
                args.append(patch[key])
        with self.transaction() as c:
            if sets:
                cur = c.execute(f"UPDATE openings SET {','.join(sets)} WHERE id=?",
                                (*args, opening_id))
                if cur.rowcount == 0:
                    return None
            elif c.execute("SELECT 1 FROM openings WHERE id=?", (opening_id,)).fetchone() is None:
                return None
        return self.get_opening(opening_id)

    def delete_opening(self, opening_id: str) -> bool:
        with self.transaction() as c:
            cur = c.execute("DELETE FROM openings WHERE id=?", (opening_id,))
        return cur.rowcount > 0

    def apply_template(self, rooms: list[dict], openings: list[tuple],
                       furniture: list[tuple]) -> dict:
        """应用户型模板：更新房间轮廓、替换门窗与家具，保留设备与账号数据。"""
        room_ids = [item["id"] for item in rooms]
        marks = ",".join("?" for _ in room_ids)
        with self.transaction() as c:
            for item in rooms:
                c.execute(
                    "UPDATE rooms SET name=?, polygon=?, walls=?, floor_id='F1' WHERE id=?",
                    (item["name"], json.dumps(item["polygon"]),
                     json.dumps(catalog.walls_from_polygon(item["polygon"])), item["id"]))
            c.execute(f"DELETE FROM openings WHERE room_id IN ({marks})", room_ids)
            for row in openings:
                c.execute(
                    "INSERT INTO openings(id,room_id,kind,x1,y1,x2,y2,swing) VALUES (?,?,?,?,?,?,?,?)",
                    row)
            c.execute(f"DELETE FROM furniture WHERE room_id IN ({marks})", room_ids)
            for row in furniture:
                c.execute("INSERT INTO furniture VALUES (?,?,?,?,?,?,?,?)", row)
            c.execute(f"UPDATE devices SET pos_x=NULL, pos_y=NULL, pos_rot=0 "
                      f"WHERE room_id IN ({marks})", room_ids)
        return {"rooms": len(rooms), "openings": len(openings), "furniture": len(furniture)}

    # ---------- 设备 ----------
    def list_devices(self, room_id: str | None = None, device_type: str | None = None,
                     q: str | None = None) -> list[dict]:
        sql = ("SELECT d.*, s.state, s.version, s.updated_at FROM devices d "
               "JOIN device_states s ON s.device_id = d.id")
        where: list[str] = []
        args: list = []
        if room_id:
            where.append("d.room_id = ?")
            args.append(room_id)
        if device_type:
            where.append("d.type = ?")
            args.append(device_type)
        if q:
            where.append("(d.name LIKE ? OR d.id LIKE ?)")
            like = f"%{q}%"
            args.extend([like, like])
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY d.id"
        with self._lock:
            rows = self._conn.execute(sql, args).fetchall()
        return [self._device_row(r) for r in rows]

    def get_device(self, device_id: str) -> dict | None:
        with self._lock:
            r = self._conn.execute(
                "SELECT d.*, s.state, s.version, s.updated_at FROM devices d "
                "JOIN device_states s ON s.device_id = d.id WHERE d.id = ?", (device_id,)).fetchone()
        return self._device_row(r) if r else None

    @staticmethod
    def _device_row(r: sqlite3.Row) -> dict:
        state = json.loads(r["state"])
        state.setdefault("online", True)
        meta = catalog.device_meta(r["type"])
        return {
            "id": r["id"], "roomId": r["room_id"], "name": r["name"], "type": r["type"],
            "capabilities": json.loads(r["capabilities"]), "driver": r["driver"],
            "icon": meta["icon"], "model": meta["model"],
            "x": r["pos_x"], "y": r["pos_y"], "rotation": r["pos_rot"],
            "state": state, "version": r["version"], "updatedAt": r["updated_at"],
        }

    def device_exists(self, device_id: str) -> bool:
        with self._lock:
            return self._conn.execute("SELECT 1 FROM devices WHERE id = ?",
                                      (device_id,)).fetchone() is not None

    def create_device(self, device: dict) -> dict:
        ts = now_iso()
        payload = json.dumps(device["state"], ensure_ascii=False)
        with self.transaction() as c:
            c.execute(
                "INSERT INTO devices(id,room_id,name,type,capabilities,driver,pos_x,pos_y,pos_rot) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (device["id"], device["roomId"], device["name"], device["type"],
                 json.dumps(device["capabilities"], ensure_ascii=False), device["driver"],
                 device.get("x"), device.get("y"), device.get("rotation", 0)))
            c.execute("INSERT INTO device_states VALUES (?,?,?,?)", (device["id"], payload, 1, ts))
            c.execute("INSERT INTO state_logs(device_id,state,source,ts) VALUES (?,?,?,?)",
                      (device["id"], payload, "register", ts))
        return self.get_device(device["id"])  # type: ignore[return-value]

    def update_device(self, device_id: str, patch: dict) -> dict | None:
        allowed = {"name": "name", "roomId": "room_id", "x": "pos_x", "y": "pos_y", "rotation": "pos_rot"}
        sets, args = [], []
        for key, col in allowed.items():
            if key in patch:
                sets.append(f"{col}=?")
                args.append(patch[key])
        with self.transaction() as c:
            if not sets:
                if c.execute("SELECT 1 FROM devices WHERE id=?", (device_id,)).fetchone() is None:
                    return None
            else:
                cur = c.execute(f"UPDATE devices SET {','.join(sets)} WHERE id=?",
                                (*args, device_id))
                if cur.rowcount == 0:
                    return None
        return self.get_device(device_id)

    def delete_device(self, device_id: str) -> bool:
        """删除设备及其状态与历史，并解绑引用它的家具。"""
        with self.transaction() as c:
            cur = c.execute("DELETE FROM devices WHERE id=?", (device_id,))
            if cur.rowcount == 0:
                return False
            c.execute("DELETE FROM device_states WHERE device_id=?", (device_id,))
            c.execute("DELETE FROM state_logs WHERE device_id=?", (device_id,))
            c.execute("UPDATE furniture SET device_id=NULL WHERE device_id=?", (device_id,))
        return True

    def state_logs(self, device_id: str, limit: int = 50) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM state_logs WHERE device_id = ? ORDER BY id DESC LIMIT ?",
                (device_id, limit)).fetchall()
        return [{"id": r["id"], "deviceId": r["device_id"], "state": json.loads(r["state"]),
                 "source": r["source"], "ts": r["ts"]} for r in rows]

    # ---------- 环境与场景 ----------
    def latest_env(self, room_id: str | None = None) -> dict | None:
        with self._lock:
            if room_id:
                r = self._conn.execute(
                    "SELECT * FROM env_samples WHERE room_id = ? "
                    "ORDER BY ts DESC, id DESC LIMIT 1",
                    (room_id,)).fetchone()
            else:
                r = self._conn.execute(
                    "SELECT * FROM env_samples ORDER BY ts DESC, id DESC LIMIT 1").fetchone()
        if not r:
            return None
        return {"roomId": r["room_id"], "temperature": r["temperature"],
                "humidity": r["humidity"], "ts": r["ts"]}

    def add_env(self, room_id: str, temperature: float, humidity: float) -> None:
        with self.transaction() as c:
            c.execute("INSERT INTO env_samples(room_id,temperature,humidity,ts) VALUES (?,?,?,?)",
                      (room_id, temperature, humidity, now_iso()))

    def env_history(self, room_id: str | None = None, limit: int = 60) -> list[dict]:
        # 先按时间取最新 N 条，再按时间正序返回，避免回填旧样本打乱曲线。
        inner = "SELECT * FROM env_samples"
        args: list = []
        if room_id:
            inner += " WHERE room_id = ?"
            args.append(room_id)
        inner += " ORDER BY ts DESC, id DESC LIMIT ?"
        args.append(limit)
        sql = f"SELECT * FROM ({inner}) ORDER BY ts ASC, id ASC"
        with self._lock:
            rows = self._conn.execute(sql, args).fetchall()
        return [{"id": r["id"], "roomId": r["room_id"], "temperature": r["temperature"],
                 "humidity": r["humidity"], "ts": r["ts"]} for r in rows]

    def list_scenes(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM scenes ORDER BY rowid").fetchall()
        return [{"id": r["id"], "name": r["name"], "enabled": bool(r["enabled"])} for r in rows]

    def get_scene(self, scene_id: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM scenes WHERE id = ?", (scene_id,)).fetchone()
        return {"id": r["id"], "name": r["name"], "enabled": bool(r["enabled"])} if r else None

    # ---------- 家具类型 ----------
    def furniture_types(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM furniture_types ORDER BY rowid").fetchall()
        return [{"id": r["id"], "name": r["name"], "w": r["w"], "h": r["h"],
                 "icon": r["icon"] or "generic"} for r in rows]

    def get_furniture_type(self, type_id: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM furniture_types WHERE id = ?",
                                   (type_id,)).fetchone()
        return ({"id": r["id"], "name": r["name"], "w": r["w"], "h": r["h"],
                 "icon": r["icon"] or "generic"} if r else None)

    def furniture_type_usage(self, type_id: str) -> int:
        with self._lock:
            r = self._conn.execute("SELECT COUNT(*) AS n FROM furniture WHERE type_id = ?",
                                   (type_id,)).fetchone()
        return int(r["n"])

    def create_furniture_type(self, item: dict) -> dict:
        with self.transaction() as c:
            c.execute(
                "INSERT INTO furniture_types(id,name,w,h,icon) VALUES (?,?,?,?,?)",
                (item["id"], item["name"], item["w"], item["h"],
                 item.get("icon") or "generic"))
        return self.get_furniture_type(item["id"])  # type: ignore[return-value]

    def update_furniture_type(self, type_id: str, patch: dict) -> dict | None:
        allowed = {"name": "name", "w": "w", "h": "h", "icon": "icon"}
        sets, args = [], []
        for key, col in allowed.items():
            if key in patch:
                sets.append(f"{col}=?")
                args.append(patch[key])
        with self.transaction() as c:
            if not sets:
                if c.execute("SELECT 1 FROM furniture_types WHERE id=?", (type_id,)).fetchone() is None:
                    return None
            else:
                cur = c.execute(f"UPDATE furniture_types SET {','.join(sets)} WHERE id=?",
                                (*args, type_id))
                if cur.rowcount == 0:
                    return None
        return self.get_furniture_type(type_id)

    def delete_furniture_type(self, type_id: str) -> bool:
        with self.transaction() as c:
            cur = c.execute("DELETE FROM furniture_types WHERE id=?", (type_id,))
        return cur.rowcount > 0

    # ---------- 家具实例 ----------
    def list_furniture(self, room_id: str | None = None, type_id: str | None = None,
                       q: str | None = None) -> list[dict]:
        sql = "SELECT * FROM furniture"
        where: list[str] = []
        args: list = []
        if room_id:
            where.append("room_id = ?")
            args.append(room_id)
        if type_id:
            where.append("type_id = ?")
            args.append(type_id)
        if q:
            where.append("(name LIKE ? OR id LIKE ?)")
            like = f"%{q}%"
            args.extend([like, like])
        if where:
            sql += " WHERE " + " AND ".join(where)
        with self._lock:
            rows = self._conn.execute(sql, args).fetchall()
        return [{"id": r["id"], "roomId": r["room_id"], "typeId": r["type_id"],
                 "name": r["name"], "x": r["x"], "y": r["y"], "rotation": r["rotation"],
                 "deviceId": r["device_id"]} for r in rows]

    def get_furniture(self, fid: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM furniture WHERE id = ?", (fid,)).fetchone()
        if not r:
            return None
        return {"id": r["id"], "roomId": r["room_id"], "typeId": r["type_id"],
                "name": r["name"], "x": r["x"], "y": r["y"], "rotation": r["rotation"],
                "deviceId": r["device_id"]}

    # ---------- 写：状态与家具 ----------
    def save_state(self, device_id: str, state: dict, expected_version: int,
                   source: str) -> tuple[int, str]:
        ts = now_iso()
        payload = json.dumps(state, ensure_ascii=False)
        with self.transaction() as c:
            cur = c.execute(
                "UPDATE device_states SET state=?, version=version+1, updated_at=? "
                "WHERE device_id=? AND version=?", (payload, ts, device_id, expected_version))
            if cur.rowcount == 0:
                raise VersionConflict(device_id)
            c.execute("INSERT INTO state_logs(device_id,state,source,ts) VALUES (?,?,?,?)",
                      (device_id, payload, source, ts))
            row = c.execute("SELECT version, updated_at FROM device_states WHERE device_id=?",
                            (device_id,)).fetchone()
        return row["version"], row["updated_at"]

    def add_furniture(self, data: dict) -> dict:
        fid = data.get("id") or "f" + uuid.uuid4().hex[:8]
        with self.transaction() as c:
            c.execute("INSERT INTO furniture VALUES (?,?,?,?,?,?,?,?)",
                      (fid, data["roomId"], data["typeId"], data.get("name", "家具"),
                       data.get("x", 0), data.get("y", 0), data.get("rotation", 0),
                       data.get("deviceId")))
        return {"id": fid, **data}

    def update_furniture(self, fid: str, patch: dict) -> dict | None:
        allowed = {"roomId": "room_id", "name": "name", "x": "x", "y": "y",
                   "rotation": "rotation", "deviceId": "device_id"}
        sets, args = [], []
        for k, col in allowed.items():
            if k in patch:
                sets.append(f"{col}=?")
                args.append(patch[k])
        if not sets:
            return next((f for f in self.list_furniture() if f["id"] == fid), None)
        with self.transaction() as c:
            c.execute(f"UPDATE furniture SET {','.join(sets)} WHERE id=?", (*args, fid))
        return next((f for f in self.list_furniture() if f["id"] == fid), None)

    def delete_furniture(self, fid: str) -> bool:
        with self.transaction() as c:
            cur = c.execute("DELETE FROM furniture WHERE id=?", (fid,))
        return cur.rowcount > 0

    # ---------- 导入导出 ----------
    def export_snapshot(self) -> dict:
        return {
            "version": 2,
            "floors": self.list_floors(),
            "rooms": self.list_rooms(),
            "openings": self.list_openings(),
            "furnitureTypes": self.furniture_types(),
            "devices": self.list_devices(),
            "furniture": self.list_furniture(),
        }

    def import_snapshot(self, data: dict, include_state: bool = True) -> dict:
        """整批 upsert；调用方必须先完成全部校验，本方法在单事务内写入。"""
        counts = {"floors": 0, "rooms": 0, "openings": 0,
                  "furnitureTypes": 0, "devices": 0, "furniture": 0}
        ts = now_iso()
        with self.transaction() as c:
            for item in data.get("floors") or []:
                c.execute(
                    "INSERT INTO floors(id,name,sort,elevation) VALUES (?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET name=excluded.name, sort=excluded.sort, "
                    "elevation=excluded.elevation",
                    (item["id"], item["name"], item.get("sort", 1), item.get("elevation", 0)))
                counts["floors"] += 1
            for item in data.get("furnitureTypes") or []:
                c.execute(
                    "INSERT INTO furniture_types(id,name,w,h,icon) VALUES (?,?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET name=excluded.name, w=excluded.w, "
                    "h=excluded.h, icon=excluded.icon",
                    (item["id"], item["name"], item["w"], item["h"],
                     item.get("icon") or "generic"))
                counts["furnitureTypes"] += 1
            for item in data.get("rooms") or []:
                c.execute(
                    "INSERT INTO rooms(id,name,polygon,walls,sort,floor_id) VALUES (?,?,?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET name=excluded.name, polygon=excluded.polygon, "
                    "walls=excluded.walls, sort=excluded.sort, floor_id=excluded.floor_id",
                    (item["id"], item["name"], json.dumps(item["polygon"]),
                     json.dumps(item.get("walls") or catalog.walls_from_polygon(item["polygon"])),
                     item.get("sort", 0), item.get("floorId") or "F1"))
                counts["rooms"] += 1
            for item in data.get("openings") or []:
                c.execute(
                    "INSERT INTO openings(id,room_id,kind,x1,y1,x2,y2,swing) "
                    "VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
                    "room_id=excluded.room_id, kind=excluded.kind, x1=excluded.x1, y1=excluded.y1, "
                    "x2=excluded.x2, y2=excluded.y2, swing=excluded.swing",
                    (item["id"], item["roomId"], item["kind"], item["x1"], item["y1"],
                     item["x2"], item["y2"], item.get("swing", 1)))
                counts["openings"] += 1
            for item in data.get("devices") or []:
                caps = catalog.TYPE_CAPS.get(item["type"], item.get("capabilities") or [])
                c.execute(
                    "INSERT INTO devices(id,room_id,name,type,capabilities,driver,pos_x,pos_y,pos_rot) "
                    "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
                    "room_id=excluded.room_id, name=excluded.name, type=excluded.type, "
                    "capabilities=excluded.capabilities, driver=excluded.driver, "
                    "pos_x=excluded.pos_x, pos_y=excluded.pos_y, pos_rot=excluded.pos_rot",
                    (item["id"], item["roomId"], item["name"], item["type"],
                     json.dumps(caps, ensure_ascii=False), item.get("driver") or "sim",
                     item.get("x"), item.get("y"), item.get("rotation") or 0))
                if include_state and item.get("state") is not None:
                    c.execute(
                        "INSERT INTO device_states(device_id,state,version,updated_at) "
                        "VALUES (?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET "
                        "state=excluded.state, version=excluded.version, "
                        "updated_at=excluded.updated_at",
                        (item["id"], json.dumps(item["state"], ensure_ascii=False),
                         int(item.get("version", 1)), item.get("updatedAt") or ts))
                else:
                    initial = catalog.INITIAL_STATE.get(item["type"], {})
                    c.execute(
                        "INSERT OR IGNORE INTO device_states(device_id,state,version,updated_at) "
                        "VALUES (?,?,?,?)",
                        (item["id"], json.dumps(initial, ensure_ascii=False), 1, ts))
                counts["devices"] += 1
            for item in data.get("furniture") or []:
                c.execute(
                    "INSERT INTO furniture(id,room_id,type_id,name,x,y,rotation,device_id) "
                    "VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
                    "room_id=excluded.room_id, type_id=excluded.type_id, name=excluded.name, "
                    "x=excluded.x, y=excluded.y, rotation=excluded.rotation, "
                    "device_id=excluded.device_id",
                    (item["id"], item["roomId"], item["typeId"], item["name"],
                     item["x"], item["y"], item["rotation"], item.get("deviceId")))
                counts["furniture"] += 1
        return counts

    # ---------- 运行配置与维护 ----------
    def list_config(self) -> dict:
        with self._lock:
            rows = self._conn.execute("SELECT key, value FROM app_config").fetchall()
        out: dict = {}
        for r in rows:
            try:
                out[r["key"]] = json.loads(r["value"])
            except (TypeError, ValueError):
                continue
        return out

    # ---------- 账号 ----------
    def get_user(self, username: str) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        return dict(row) if row else None

    def user_count(self) -> int:
        with self._lock:
            return self._conn.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]

    def update_password(self, username: str, password_hash: str) -> bool:
        """更新口令哈希并递增 token_version，使该账号此前签发的令牌全部失效。"""
        with self.transaction() as c:
            cur = c.execute(
                "UPDATE users SET password_hash = ?, "
                "token_version = COALESCE(token_version, 1) + 1 WHERE username = ?",
                (password_hash, username))
        return cur.rowcount > 0

    # ---------- 统一审计日志 ----------
    def add_audit(self, item: dict) -> None:
        detail = item.get("detail")
        payload = json.dumps(detail, ensure_ascii=False, default=str) if detail is not None else None
        with self.transaction() as c:
            c.execute(
                "INSERT INTO audit_logs(ts,actor,actor_role,action,target_type,target_id,"
                "target_name,room_id,detail,result) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (item.get("ts") or now_iso(), item.get("actor") or "system",
                 item.get("actorRole") or "user", item["action"], item["targetType"],
                 item.get("targetId"), item.get("targetName"), item.get("roomId"),
                 payload, item.get("result") or "ok"))

    def list_audit(self, limit: int = 100, offset: int = 0, action: str | None = None,
                   actor: str | None = None, target_type: str | None = None,
                   q: str | None = None, room_id: str | None = None) -> dict:
        where: list[str] = []
        args: list = []
        if action:
            where.append("action = ?")
            args.append(action)
        if actor:
            where.append("actor = ?")
            args.append(actor)
        if target_type:
            where.append("target_type = ?")
            args.append(target_type)
        if room_id:
            where.append("room_id = ?")
            args.append(room_id)
        if q:
            like = f"%{q}%"
            where.append("(actor LIKE ? OR action LIKE ? OR target_id LIKE ? "
                         "OR target_name LIKE ? OR detail LIKE ?)")
            args.extend([like, like, like, like, like])
        clause = (" WHERE " + " AND ".join(where)) if where else ""
        with self._lock:
            total = self._conn.execute(
                f"SELECT COUNT(*) AS n FROM audit_logs{clause}", args).fetchone()["n"]
            rows = self._conn.execute(
                f"SELECT * FROM audit_logs{clause} ORDER BY id DESC LIMIT ? OFFSET ?",
                (*args, limit, offset)).fetchall()
        items = []
        for r in rows:
            try:
                detail = json.loads(r["detail"]) if r["detail"] else None
            except (TypeError, ValueError):
                detail = r["detail"]
            items.append({
                "id": r["id"], "ts": r["ts"], "actor": r["actor"],
                "actorRole": r["actor_role"], "action": r["action"],
                "targetType": r["target_type"], "targetId": r["target_id"],
                "targetName": r["target_name"], "roomId": r["room_id"],
                "detail": detail, "result": r["result"],
            })
        return {"items": items, "total": total}

    # ---------- 配置 ----------
    def get_config(self, key: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT value FROM app_config WHERE key = ?", (key,)).fetchone()
        if not r:
            return None
        try:
            return json.loads(r["value"])
        except (TypeError, ValueError):
            return None

    def set_config(self, key: str, value: dict, actor: str = "owner") -> None:
        ts = now_iso()
        payload = json.dumps(value, ensure_ascii=False)
        with self.transaction() as c:
            row = c.execute("SELECT value FROM app_config WHERE key = ?", (key,)).fetchone()
            old = row["value"] if row else None
            c.execute(
                "INSERT INTO app_config(key,value,updated_at) VALUES (?,?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                (key, payload, ts))
            c.execute(
                "INSERT INTO config_audit(ts,actor,key,old_value,new_value) VALUES (?,?,?,?,?)",
                (ts, actor, key, old, payload))

    def config_audit(self, limit: int = 20) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM config_audit ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [{"id": r["id"], "ts": r["ts"], "actor": r["actor"], "key": r["key"],
                 "oldValue": json.loads(r["old_value"]) if r["old_value"] else None,
                 "newValue": json.loads(r["new_value"]) if r["new_value"] else None}
                for r in rows]

    def add_climate_decision(self, item: dict) -> None:
        with self.transaction() as c:
            c.execute(
                "INSERT INTO climate_decisions(ts,device_id,room_id,current_temp,target_temp,"
                "action,reason) VALUES (?,?,?,?,?,?,?)",
                (item["ts"], item["deviceId"], item["roomId"], item["currentTemp"],
                 item["targetTemp"], item["action"], item["reason"]))

    def climate_decisions(self, device_id: str | None = None,
                          limit: int = 50) -> list[dict]:
        sql = "SELECT * FROM climate_decisions"
        args: list = []
        if device_id:
            sql += " WHERE device_id = ?"
            args.append(device_id)
        sql += " ORDER BY id DESC LIMIT ?"
        args.append(limit)
        with self._lock:
            rows = self._conn.execute(sql, args).fetchall()
        return [{"id": r["id"], "ts": r["ts"], "deviceId": r["device_id"],
                 "roomId": r["room_id"], "currentTemp": r["current_temp"],
                 "targetTemp": r["target_temp"], "action": r["action"],
                 "reason": r["reason"]} for r in rows]

    def last_state_source(self, device_id: str) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT source FROM state_logs WHERE device_id = ? ORDER BY id DESC LIMIT 1",
                (device_id,)).fetchone()
        return row["source"] if row else None

    def manual_override_devices(self, window_seconds: int) -> set[str]:
        """返回窗口期内最近一次来源为用户操作的设备集合（自动策略暂时让位）。

        用户操作包括手动控制（manual）、自然语言指令（nl）与场景触发（scene:*）。
        """
        if window_seconds <= 0:
            return set()
        cutoff = (datetime.now(timezone.utc).astimezone()
                  - timedelta(seconds=window_seconds)).isoformat(timespec="seconds")
        with self._lock:
            rows = self._conn.execute(
                "SELECT s.device_id FROM state_logs s JOIN ("
                "  SELECT device_id, MAX(id) AS mid FROM state_logs GROUP BY device_id"
                ") m ON s.id = m.mid WHERE (s.source = 'manual' OR s.source = 'nl'"
                " OR s.source LIKE 'scene:%') AND s.ts >= ?",
                (cutoff,)).fetchall()
        return {r["device_id"] for r in rows}

    def add_automation_decision(self, item: dict) -> None:
        with self.transaction() as c:
            c.execute(
                "INSERT INTO automation_decisions(ts,device_id,room_id,rule,action,reason) "
                "VALUES (?,?,?,?,?,?)",
                (item["ts"], item["deviceId"], item["roomId"], item["rule"],
                 item["action"], item["reason"]))

    def automation_decisions(self, limit: int = 50,
                             room_id: str | None = None) -> list[dict]:
        sql = "SELECT * FROM automation_decisions"
        args: list = []
        if room_id:
            sql += " WHERE room_id = ?"
            args.append(room_id)
        sql += " ORDER BY id DESC LIMIT ?"
        args.append(limit)
        with self._lock:
            rows = self._conn.execute(sql, args).fetchall()
        return [{"id": r["id"], "ts": r["ts"], "deviceId": r["device_id"],
                 "roomId": r["room_id"], "rule": r["rule"],
                 "action": r["action"], "reason": r["reason"]} for r in rows]

    def reset_demo(self, mode: str) -> dict:
        """切换演示数据：full 重置为完整种子（一层+二层）；blank 清空为空白一层。"""
        if mode not in ("full", "blank"):
            raise ValueError(mode)
        with self.transaction() as c:
            for table in ("rooms", "devices", "device_states", "state_logs", "env_samples",
                          "furniture", "openings", "floors", "climate_decisions",
                          "automation_decisions", "scenes"):
                c.execute(f"DELETE FROM {table}")
            c.execute("DELETE FROM app_config WHERE key = 'customScenes'")
            if mode == "full":
                c.execute("DELETE FROM furniture_types")
        if mode == "full":
            self._seed_floors()
            self._seed()
            self._seed_floor_two()
            self._seed_openings()
            self._backfill_env()
        else:
            with self.transaction() as c:
                c.execute("INSERT INTO floors(id,name,sort,elevation) VALUES (?,?,?,?)",
                          ("F1", "一层", 1, 0.0))
                for sid, sname, enabled in catalog.SCENES:
                    c.execute("INSERT INTO scenes VALUES (?,?,?)", (sid, sname, enabled))
        with self._lock:
            return {
                "mode": mode,
                "rooms": self._conn.execute("SELECT COUNT(*) AS n FROM rooms").fetchone()["n"],
                "devices": self._conn.execute("SELECT COUNT(*) AS n FROM devices").fetchone()["n"],
                "furniture": self._conn.execute("SELECT COUNT(*) AS n FROM furniture").fetchone()["n"],
                "openings": self._conn.execute("SELECT COUNT(*) AS n FROM openings").fetchone()["n"],
            }

    def backup_to(self, dest: str | Path) -> Path:
        """使用 SQLite 在线备份 API 生成一致性副本，不阻塞正在进行的写入。"""
        target = Path(dest)
        target.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            out = sqlite3.connect(str(target))
            try:
                self._conn.backup(out)
            finally:
                out.close()
        return target

    def add_maintenance_log(self, action: str, detail: dict) -> None:
        with self.transaction() as c:
            c.execute("INSERT INTO maintenance_logs(ts,action,detail) VALUES (?,?,?)",
                      (now_iso(), action, json.dumps(detail, ensure_ascii=False)))

    def maintenance_logs(self, limit: int = 20) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM maintenance_logs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [{"id": r["id"], "ts": r["ts"], "action": r["action"],
                 "detail": json.loads(r["detail"])} for r in rows]

    def prune_logs(self, retention_days: int, max_rows: int) -> dict:
        """清理过期与超额状态日志；有删除时写一条维护日志。"""
        cutoff = (datetime.now(timezone.utc).astimezone()
                  - timedelta(days=max(0, retention_days))).isoformat(timespec="seconds")
        with self.transaction() as c:
            expired = c.execute("DELETE FROM state_logs WHERE ts < ?", (cutoff,)).rowcount
            count = c.execute("SELECT COUNT(*) AS n FROM state_logs").fetchone()["n"]
            excess = 0
            if count > max_rows:
                row = c.execute("SELECT id FROM state_logs ORDER BY id DESC LIMIT 1 OFFSET ?",
                                (max_rows - 1,)).fetchone()
                if row:
                    excess = c.execute("DELETE FROM state_logs WHERE id < ?", (row["id"],)).rowcount
        detail = {"expired": expired, "excess": excess,
                  "retentionDays": retention_days, "maxRows": max_rows}
        if expired or excess:
            self.add_maintenance_log("state_logs.prune", detail)
        return detail

    def _maintain_logs(self) -> None:
        try:
            cfg = load_config(self)
        except Exception:
            cfg = DEFAULT_CONFIG
        logs = cfg.get("logs") or DEFAULT_CONFIG["logs"]
        self.prune_logs(int(logs.get("retentionDays", 7)), int(logs.get("maxRows", 100000)))
