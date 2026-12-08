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

from . import catalog


class VersionConflict(Exception):
    pass


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


SCHEMA = """
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, polygon TEXT NOT NULL,
  walls TEXT, sort INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
  capabilities TEXT NOT NULL, driver TEXT NOT NULL DEFAULT 'sim'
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
  id TEXT PRIMARY KEY, name TEXT NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS furniture (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, type_id TEXT NOT NULL, name TEXT NOT NULL,
  x REAL NOT NULL, y REAL NOT NULL, rotation INTEGER NOT NULL DEFAULT 0, device_id TEXT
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
            self._seed()
            self._backfill_env()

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
            self._conn.commit()

    def _seed(self) -> None:
        cur = self._conn.execute("SELECT COUNT(*) AS n FROM rooms")
        if cur.fetchone()["n"]:
            return
        for rid, name, polygon, sort in catalog.ROOMS:
            self._conn.execute("INSERT INTO rooms VALUES (?,?,?,?,?)",
                               (rid, name, json.dumps(polygon),
                                json.dumps(catalog.walls_from_polygon(polygon)), sort))
        for fid, fname, w, h in catalog.FURNITURE_TYPES:
            self._conn.execute("INSERT INTO furniture_types VALUES (?,?,?,?)", (fid, fname, w, h))
        ts = now_iso()
        for did, room, name, typ in catalog.DEVICES:
            caps = catalog.TYPE_CAPS[typ]
            self._conn.execute("INSERT INTO devices VALUES (?,?,?,?,?,?)",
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
                "walls": walls, "sort": r["sort"]}

    def list_rooms(self) -> list[dict]:
        with self._lock:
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
            c.execute("INSERT INTO rooms(id,name,polygon,walls,sort) VALUES (?,?,?,?,?)",
                      (room["id"], room["name"], json.dumps(room["polygon"]),
                       json.dumps(room["walls"]), room["sort"]))
        return self.get_room(room["id"])  # type: ignore[return-value]

    def update_room(self, room_id: str, patch: dict) -> dict | None:
        allowed = {"name": "name", "polygon": "polygon", "walls": "walls", "sort": "sort"}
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

    def delete_room(self, room_id: str) -> bool:
        with self.transaction() as c:
            cur = c.execute("DELETE FROM rooms WHERE id=?", (room_id,))
            if cur.rowcount:
                c.execute("DELETE FROM env_samples WHERE room_id=?", (room_id,))
        return cur.rowcount > 0

    # ---------- 设备 ----------
    def list_devices(self, room_id: str | None = None) -> list[dict]:
        sql = ("SELECT d.*, s.state, s.version, s.updated_at FROM devices d "
               "JOIN device_states s ON s.device_id = d.id")
        args: tuple = ()
        if room_id:
            sql += " WHERE d.room_id = ?"
            args = (room_id,)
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
        return {
            "id": r["id"], "roomId": r["room_id"], "name": r["name"], "type": r["type"],
            "capabilities": json.loads(r["capabilities"]), "driver": r["driver"],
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
            c.execute("INSERT INTO devices VALUES (?,?,?,?,?,?)",
                      (device["id"], device["roomId"], device["name"], device["type"],
                       json.dumps(device["capabilities"], ensure_ascii=False), device["driver"]))
            c.execute("INSERT INTO device_states VALUES (?,?,?,?)", (device["id"], payload, 1, ts))
            c.execute("INSERT INTO state_logs(device_id,state,source,ts) VALUES (?,?,?,?)",
                      (device["id"], payload, "register", ts))
        return self.get_device(device["id"])  # type: ignore[return-value]

    def update_device(self, device_id: str, patch: dict) -> dict | None:
        allowed = {"name": "name", "roomId": "room_id"}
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
        return [{"id": r["id"], "name": r["name"], "w": r["w"], "h": r["h"]} for r in rows]

    def get_furniture_type(self, type_id: str) -> dict | None:
        with self._lock:
            r = self._conn.execute("SELECT * FROM furniture_types WHERE id = ?",
                                   (type_id,)).fetchone()
        return {"id": r["id"], "name": r["name"], "w": r["w"], "h": r["h"]} if r else None

    def furniture_type_usage(self, type_id: str) -> int:
        with self._lock:
            r = self._conn.execute("SELECT COUNT(*) AS n FROM furniture WHERE type_id = ?",
                                   (type_id,)).fetchone()
        return int(r["n"])

    def create_furniture_type(self, item: dict) -> dict:
        with self.transaction() as c:
            c.execute("INSERT INTO furniture_types VALUES (?,?,?,?)",
                      (item["id"], item["name"], item["w"], item["h"]))
        return self.get_furniture_type(item["id"])  # type: ignore[return-value]

    def update_furniture_type(self, type_id: str, patch: dict) -> dict | None:
        allowed = {"name": "name", "w": "w", "h": "h"}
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
    def list_furniture(self, room_id: str | None = None) -> list[dict]:
        sql = "SELECT * FROM furniture"
        args: tuple = ()
        if room_id:
            sql += " WHERE room_id = ?"
            args = (room_id,)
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
