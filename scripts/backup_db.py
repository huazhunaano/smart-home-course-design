# -*- coding: utf-8 -*-
"""数据库备份与恢复脚本（SQLite 在线备份 API，运行中也可执行）。

用法：
    python scripts/backup_db.py                       # 备份到 backups/ 并保留最近 14 份
    python scripts/backup_db.py --keep 30             # 自定义保留份数
    python scripts/backup_db.py --db D:/path/x.db     # 指定数据库（默认 server/data/smart_home.db）
    python scripts/backup_db.py --list                # 列出已有备份
    python scripts/backup_db.py --restore backups/xxx.db   # 恢复（先自动备份当前库）

恢复前请先停止后端进程，脚本会校验目标文件是否为可读的 SQLite 数据库。
"""
from __future__ import annotations

import argparse
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = ROOT / "server" / "data" / "smart_home.db"
DEFAULT_BACKUP_DIR = ROOT / "backups"


def _check_sqlite(path: Path) -> None:
    if not path.exists():
        raise SystemExit(f"文件不存在：{path}")
    try:
        conn = sqlite3.connect(str(path))
        try:
            conn.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()
        finally:
            conn.close()
    except sqlite3.DatabaseError as exc:
        raise SystemExit(f"不是有效的 SQLite 数据库：{path}（{exc}）") from exc


def backup(db: Path, backup_dir: Path) -> Path:
    _check_sqlite(db)
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    dest = backup_dir / f"smart_home-{stamp}.db"
    src = sqlite3.connect(str(db))
    try:
        dst = sqlite3.connect(str(dest))
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    _check_sqlite(dest)
    return dest


def prune(backup_dir: Path, keep: int) -> list[Path]:
    files = sorted(backup_dir.glob("smart_home-*.db"), key=lambda p: p.stat().st_mtime, reverse=True)
    removed = files[max(keep, 1):]
    for item in removed:
        item.unlink()
    return removed


def restore(db: Path, source: Path) -> Path | None:
    _check_sqlite(source)
    safety = None
    if db.exists():
        safety = backup(db, db.parent / "backups")
    db.parent.mkdir(parents=True, exist_ok=True)
    for sidecar in (".db-wal", ".db-shm"):
        path = Path(str(db) + sidecar[3:])
        if path.exists():
            path.unlink()
    shutil.copy2(source, db)
    return safety


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="智能家居系统数据库备份/恢复")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--dir", type=Path, default=DEFAULT_BACKUP_DIR)
    parser.add_argument("--keep", type=int, default=14)
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--restore", type=Path)
    args = parser.parse_args(argv)

    if args.list:
        files = sorted(args.dir.glob("smart_home-*.db"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not files:
            print(f"暂无备份：{args.dir}")
        for item in files:
            size_kb = item.stat().st_size / 1024
            print(f"{item.name}\t{size_kb:.1f} KB")
        return 0

    if args.restore:
        if not args.db.exists():
            print(f"当前数据库不存在：{args.db}，将直接恢复")
        safety = restore(args.db, args.restore)
        print(f"已从 {args.restore} 恢复到 {args.db}")
        if safety:
            print(f"恢复前已自动备份当前库：{safety}")
        return 0

    dest = backup(args.db, args.dir)
    removed = prune(args.dir, args.keep)
    print(f"备份完成：{dest}")
    if removed:
        print(f"已清理 {len(removed)} 份过期备份（保留最近 {args.keep} 份）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
