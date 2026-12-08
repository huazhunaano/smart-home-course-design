# -*- coding: utf-8 -*-
"""生成 P12 压测数据：100 台设备 + 50 件家具。

用法：python scripts/perf_seed.py [db_path]
默认写入 .local/perf.db；重复执行不会重复插入。
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from app.drivers import DriverRegistry  # noqa: E402
from app.inventory import InventoryService  # noqa: E402
from app.repository import Repository  # noqa: E402

TARGET_DEVICES = 100
TARGET_FURNITURE = 50


def main() -> None:
    db_path = sys.argv[1] if len(sys.argv) > 1 else str(ROOT / ".local" / "perf.db")
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    repo = Repository(db_path)
    inventory = InventoryService(repo, DriverRegistry(repo))
    rooms = [r["id"] for r in repo.list_rooms()]

    devices = repo.list_devices()
    for index in range(len(devices), TARGET_DEVICES):
        room_id = rooms[index % len(rooms)]
        inventory.create_device({
            "roomId": room_id, "type": "light",
            "name": f"压测灯 {index + 1}",
        })

    furniture = repo.list_furniture()
    for index in range(len(furniture), TARGET_FURNITURE):
        room_id = rooms[index % len(rooms)]
        inventory.create_furniture({
            "roomId": room_id, "typeId": "desk",
            "name": f"压测桌 {index + 1}",
        })

    print(f"database: {db_path}")
    print(f"devices: {len(repo.list_devices())}, furniture: {len(repo.list_furniture())}")


if __name__ == "__main__":
    main()
